use crate::db::{now_ms, MochyDatabase};
use crate::importer::{SpotifyClient, DESKTOP_USER_AGENT};
use crate::innertube::{InnerTube, YouTube, USER_AGENT_WEB};
use crate::models::{Artist, DbSong, ImportProgress, ImportResult, ImportedTrack, LocalFileRecord, ParsedImport};
use crate::proxy::LocalStreamProxy;
use crate::soundcloud;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use url::Url;

const SUPPORTED_AUDIO_EXTS: [&str; 7] = ["mp3", "m4a", "flac", "wav", "ogg", "opus", "aac"];

pub fn detect_platform_from_url(url: &str) -> Option<&'static str> {
    let lower = url.trim().to_lowercase();
    if lower.is_empty() {
        return None;
    }
    if lower.starts_with("spotify:") || lower.contains("open.spotify.com/") {
        return Some("spotify");
    }
    if lower.contains("youtube.com/")
        || lower.contains("music.youtube.com/")
        || lower.contains("youtu.be/")
    {
        return Some("youtube");
    }
    if lower.contains("music.apple.com/") {
        return Some("apple_music");
    }
    if lower.contains("soundcloud.com/") || lower.contains("on.soundcloud.com/") {
        return Some("soundcloud");
    }
    None
}

pub fn extract_youtube_playlist_id(url: &str) -> Option<String> {
    let parsed = Url::parse(url.trim()).ok()?;
    for (k, v) in parsed.query_pairs() {
        if k == "list" {
            let trimmed = v.trim();
            if !trimmed.is_empty()
                && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn decode_html_entities(s: &str) -> String {
    s.replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
}

fn strip_html_tags(s: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    decode_html_entities(&re.replace_all(s, ""))
        .trim()
        .to_string()
}

fn parse_iso8601_duration_ms(raw: &str) -> Option<i64> {
    static ISO_DUR_RE: OnceLock<Regex> = OnceLock::new();
    let re = ISO_DUR_RE
        .get_or_init(|| Regex::new(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$").unwrap());
    let caps = re.captures(raw.trim())?;
    let h: i64 = caps.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
    let m: i64 = caps.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
    let s: i64 = caps.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
    let total = h * 3600 + m * 60 + s;
    if total > 0 {
        Some(total * 1000)
    } else {
        None
    }
}

fn format_apple_artwork(template: &str) -> String {
    template
        .replace("{w}", "500")
        .replace("{h}", "500")
        .replace("{f}", "jpg")
        .replace("{c}", "bb")
}

fn collect_apple_tracks_recursive(
    val: &Value,
    default_album: Option<&str>,
    seen: &mut HashSet<String>,
    tracks: &mut Vec<ImportedTrack>,
) {
    match val {
        Value::Object(map) => {
            // Pattern A: serialized-server-data track-lockup item
            let title_opt = map
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let artist_opt = map
                .get("artistName")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or_else(|| {
                    map.get("subtitleLinks")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|item| item.get("title").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .filter(|s| !s.trim().is_empty())
                });
            let is_song_like = map.get("duration").is_some()
                || map.get("durationInMillis").is_some()
                || map.get("trackNumber").is_some()
                || map
                    .get("contentDescriptor")
                    .and_then(|d| d.get("kind"))
                    .and_then(|k| k.as_str())
                    == Some("song");

            if is_song_like {
                if let (Some(title), Some(artist)) = (title_opt, artist_opt) {
                    let dur_ms = map
                        .get("durationInMillis")
                        .and_then(|v| v.as_i64())
                        .or_else(|| map.get("duration").and_then(|v| v.as_i64()));
                    let key = format!(
                        "{}::{}",
                        title.to_lowercase(),
                        artist.to_lowercase()
                    );
                    if seen.insert(key) {
                        let thumb = val
                            .pointer("/artwork/dictionary/url")
                            .or_else(|| val.pointer("/artwork/url"))
                            .and_then(|v| v.as_str())
                            .map(format_apple_artwork);
                        let sid = val
                            .pointer("/contentDescriptor/identifiers/storeAdamID")
                            .or_else(|| map.get("id"))
                            .and_then(|v| v.as_str())
                            .map(|id| format!("am:{id}"));
                        tracks.push(ImportedTrack {
                            title: decode_html_entities(title),
                            artist: decode_html_entities(&artist),
                            album: map
                                .get("albumName")
                                .and_then(|v| v.as_str())
                                .map(str::to_string)
                                .or_else(|| default_album.map(str::to_string)),
                            duration_ms: dur_ms,
                            source_id: sid,
                            thumbnail_url: thumb,
                            added_at_ms: None,
                        });
                    }
                    return;
                }
            }

            // Pattern B: catalog JSON attributes style
            if let Some(attrs_val) = map.get("attributes") {
                if let Some(attrs) = attrs_val.as_object() {
                    let kind_ok = map.get("type").and_then(|v| v.as_str()) == Some("songs")
                        || attrs.get("durationInMillis").is_some();
                    if kind_ok {
                        if let (Some(name), Some(artist)) = (
                            attrs.get("name").and_then(|v| v.as_str()),
                            attrs.get("artistName").and_then(|v| v.as_str()),
                        ) {
                            let key = format!("{}::{}", name.to_lowercase(), artist.to_lowercase());
                            if seen.insert(key) {
                                let thumb = attrs_val
                                    .pointer("/artwork/url")
                                    .and_then(|v| v.as_str())
                                    .map(format_apple_artwork);
                                tracks.push(ImportedTrack {
                                    title: name.to_string(),
                                    artist: artist.to_string(),
                                    album: attrs
                                        .get("albumName")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string)
                                        .or_else(|| default_album.map(str::to_string)),
                                    duration_ms: attrs.get("durationInMillis").and_then(|v| v.as_i64()),
                                    source_id: map
                                        .get("id")
                                        .and_then(|v| v.as_str())
                                        .map(|id| format!("am:{id}")),
                                    thumbnail_url: thumb,
                                    added_at_ms: None,
                                });
                            }
                            return;
                        }
                    }
                }
            }

            for child in map.values() {
                collect_apple_tracks_recursive(child, default_album, seen, tracks);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_apple_tracks_recursive(item, default_album, seen, tracks);
            }
        }
        _ => {}
    }
}

pub fn parse_apple_music_html(html: &str, url: &str) -> Result<ParsedImport, String> {
    static SERIALIZED_RE: OnceLock<Regex> = OnceLock::new();
    static LD_JSON_RE: OnceLock<Regex> = OnceLock::new();
    static OG_TITLE_RE: OnceLock<Regex> = OnceLock::new();
    static OG_IMAGE_RE: OnceLock<Regex> = OnceLock::new();

    let serialized_re = SERIALIZED_RE.get_or_init(|| {
        Regex::new(r#"(?s)<script[^>]*id=["']serialized-server-data["'][^>]*>(.*?)</script>"#)
            .unwrap()
    });
    let ld_re = LD_JSON_RE.get_or_init(|| {
        Regex::new(r#"(?s)<script[^>]*type=["']application/ld\+json["'][^>]*>(.*?)</script>"#)
            .unwrap()
    });
    let og_title_re = OG_TITLE_RE
        .get_or_init(|| Regex::new(r#"(?i)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#).unwrap());
    let og_img_re = OG_IMAGE_RE
        .get_or_init(|| Regex::new(r#"(?i)<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']"#).unwrap());

    let import_type = if url.contains("/album/") {
        "album"
    } else if url.contains("/song/") || url.contains("i=") {
        "track"
    } else {
        "playlist"
    }
    .to_string();

    let mut page_title = og_title_re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| strip_html_tags(m.as_str()))
        .unwrap_or_else(|| "Apple Music".to_string());
    if let Some(stripped) = page_title.strip_suffix("on Apple Music") {
        page_title = stripped.trim().trim_end_matches(['-', ' ']).to_string();
    }
    let mut cover_url = og_img_re
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string());

    let mut tracks: Vec<ImportedTrack> = Vec::new();
    let mut seen = HashSet::new();

    // 1. Prefer serialized-server-data JSON
    if let Some(caps) = serialized_re.captures(html) {
        if let Ok(json_val) = serde_json::from_str::<Value>(&caps[1]) {
            if let Some(header_title) = json_val
                .pointer("/data/0/data/sections/0/items/0/title")
                .or_else(|| json_val.pointer("/0/data/sections/0/items/0/title"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                page_title = header_title.to_string();
            }
            if cover_url.is_none() {
                cover_url = json_val
                    .pointer("/0/data/sections/0/items/0/artwork/dictionary/url")
                    .or_else(|| json_val.pointer("/data/0/data/sections/0/items/0/artwork/dictionary/url"))
                    .and_then(|v| v.as_str())
                    .map(format_apple_artwork);
            }
            let album_hint = if import_type == "album" {
                Some(page_title.as_str())
            } else {
                None
            };
            collect_apple_tracks_recursive(&json_val, album_hint, &mut seen, &mut tracks);
        }
    }

    // 2. Fallback to application/ld+json schema
    if tracks.is_empty() {
        for caps in ld_re.captures_iter(html) {
            let Ok(ld_val) = serde_json::from_str::<Value>(&caps[1]) else {
                continue;
            };
            if let Some(name) = ld_val.get("name").and_then(|v| v.as_str()) {
                if !name.trim().is_empty() {
                    page_title = decode_html_entities(name.trim());
                }
            }
            if let Some(arr) = ld_val
                .get("track")
                .or_else(|| ld_val.get("tracks"))
                .and_then(|v| v.as_array())
            {
                for item in arr {
                    let Some(t_name) = item.get("name").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    let artist = item
                        .pointer("/byArtist/0/name")
                        .or_else(|| item.pointer("/byArtist/name"))
                        .and_then(|v| v.as_str())
                        .or_else(|| ld_val.pointer("/byArtist/0/name").and_then(|v| v.as_str()))
                        .or_else(|| ld_val.pointer("/byArtist/name").and_then(|v| v.as_str()))
                        .unwrap_or("Unknown")
                        .to_string();
                    let dur_ms = item
                        .get("duration")
                        .and_then(|v| v.as_str())
                        .and_then(parse_iso8601_duration_ms);
                    let key = format!("{}::{}", t_name.to_lowercase(), artist.to_lowercase());
                    if seen.insert(key) {
                        tracks.push(ImportedTrack {
                            title: decode_html_entities(t_name.trim()),
                            artist: decode_html_entities(artist.trim()),
                            album: if import_type == "album" {
                                Some(page_title.clone())
                            } else {
                                None
                            },
                            duration_ms: dur_ms,
                            source_id: None,
                            thumbnail_url: cover_url.clone(),
                            added_at_ms: None,
                        });
                    }
                }
            }
        }
    }

    if tracks.is_empty() {
        return Err("Không đọc được danh sách bài hát từ link Apple Music này. Vui lòng đảm bảo link ở chế độ Công khai.".to_string());
    }

    let total = tracks.len();
    Ok(ParsedImport {
        import_type,
        id: format!("am_{}", now_ms()),
        title: page_title,
        subtitle: Some("Apple Music".to_string()),
        cover_url,
        tracks,
        total,
        source_url: Some(url.to_string()),
        platform: Some("apple_music".to_string()),
    })
}

pub async fn parse_apple_music_link(client: &Client, url: &str) -> Result<ParsedImport, String> {
    let trimmed = url.trim();
    let res = client
        .get(trimmed)
        .header("User-Agent", DESKTOP_USER_AGENT)
        .header("Accept", "text/html,application/xhtml+xml")
        .header("Accept-Language", "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7")
        .send()
        .await
        .map_err(|e| format!("Không thể kết nối Apple Music: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Apple Music phản hồi HTTP {}", res.status().as_u16()));
    }
    let html = res.text().await.map_err(|e| e.to_string())?;
    parse_apple_music_html(&html, trimmed)
}

fn sc_artwork(val: &Value) -> Option<String> {
    val.get("artwork_url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| val.pointer("/user/avatar_url").and_then(|v| v.as_str()))
        .map(|u| u.replace("-large.", "-t500x500."))
}

pub async fn parse_soundcloud_link(client: &Client, url: &str) -> Result<ParsedImport, String> {
    let trimmed = url.trim();
    let mut resolved: Option<(Value, String)> = None;
    let mut force_refresh = false;

    for attempt in 0..2 {
        let cid = soundcloud::get_client_id(client, force_refresh).await?;
        let resolve_url = format!(
            "https://api-v2.soundcloud.com/resolve?url={}&client_id={}",
            urlencoding::encode(trimmed),
            urlencoding::encode(&cid)
        );
        let res = client
            .get(&resolve_url)
            .header("User-Agent", USER_AGENT_WEB)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("Không thể kết nối SoundCloud: {e}"))?;
        let status = res.status().as_u16();
        if (status == 401 || status == 403) && attempt == 0 {
            force_refresh = true;
            continue;
        }
        if !res.status().is_success() {
            return Err(format!("SoundCloud phản hồi lỗi HTTP {status}"));
        }
        let body = res
            .json::<Value>()
            .await
            .map_err(|e| format!("Dữ liệu SoundCloud không hợp lệ: {e}"))?;
        resolved = Some((body, cid));
        break;
    }

    let Some((data, cid)) = resolved else {
        return Err("Không thể đọc dữ liệu từ link SoundCloud này.".to_string());
    };

    let kind = data.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let to_imported_track = |tr: &Value| -> Option<ImportedTrack> {
        let title = tr.get("title").and_then(|v| v.as_str())?.trim().to_string();
        if title.is_empty() {
            return None;
        }
        let artist = tr
            .pointer("/user/username")
            .and_then(|v| v.as_str())
            .unwrap_or("SoundCloud")
            .trim()
            .to_string();
        let dur_ms = tr.get("duration").and_then(|v| v.as_i64());
        let id_num = tr.get("id").and_then(|v| v.as_u64());
        Some(ImportedTrack {
            title,
            artist,
            album: None,
            duration_ms: dur_ms,
            source_id: id_num.map(|id| format!("sc:{id}")),
            thumbnail_url: sc_artwork(tr),
            added_at_ms: None,
        })
    };

    if kind == "track" {
        let track = to_imported_track(&data)
            .ok_or_else(|| "Không đọc được thông tin bài hát SoundCloud.".to_string())?;
        return Ok(ParsedImport {
            import_type: "track".to_string(),
            id: data
                .get("id")
                .map(|v| v.to_string())
                .unwrap_or_else(|| format!("sc_{}", now_ms())),
            title: track.title.clone(),
            subtitle: Some(track.artist.clone()),
            cover_url: sc_artwork(&data),
            tracks: vec![track],
            total: 1,
            source_url: Some(trimmed.to_string()),
            platform: Some("soundcloud".to_string()),
        });
    }

    if kind == "playlist" || data.get("tracks").is_some() {
        let pl_title = data
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("SoundCloud Playlist")
            .trim()
            .to_string();
        let owner = data
            .pointer("/user/username")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let cover_url = sc_artwork(&data);
        let raw_tracks = data
            .get("tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut tracks = Vec::new();
        let mut stub_ids = Vec::new();

        for tr in &raw_tracks {
            if let Some(parsed_tr) = to_imported_track(tr) {
                tracks.push(parsed_tr);
            } else if let Some(id_num) = tr.get("id").and_then(|v| v.as_u64()) {
                stub_ids.push(id_num.to_string());
            }
        }

        // Batch hydrate stub tracks (SoundCloud playlists > ~5 items omit metadata for later items)
        for chunk in stub_ids.chunks(50) {
            let ids_param = chunk.join(",");
            let batch_url = format!(
                "https://api-v2.soundcloud.com/tracks?ids={}&client_id={}",
                urlencoding::encode(&ids_param),
                urlencoding::encode(&cid)
            );
            if let Ok(resp) = client
                .get(&batch_url)
                .header("User-Agent", USER_AGENT_WEB)
                .header("Accept", "application/json")
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(arr) = resp.json::<Vec<Value>>().await {
                        for tr in &arr {
                            if let Some(parsed_tr) = to_imported_track(tr) {
                                tracks.push(parsed_tr);
                            }
                        }
                    }
                }
            }
        }

        if tracks.is_empty() {
            return Err("Playlist SoundCloud này trống hoặc không ở chế độ Công khai.".to_string());
        }

        let total = tracks.len();
        return Ok(ParsedImport {
            import_type: if data.get("is_album").and_then(|v| v.as_bool()) == Some(true) {
                "album".to_string()
            } else {
                "playlist".to_string()
            },
            id: data
                .get("id")
                .map(|v| v.to_string())
                .unwrap_or_else(|| format!("sc_{}", now_ms())),
            title: pl_title,
            subtitle: owner,
            cover_url,
            tracks,
            total,
            source_url: Some(trimmed.to_string()),
            platform: Some("soundcloud".to_string()),
        });
    }

    Err("Link SoundCloud cần là link Bài hát (Track), Album hoặc Playlist công khai.".to_string())
}

pub async fn parse_universal_link(
    client: &Client,
    inner: &InnerTube,
    url: &str,
    spotify_token: Option<&str>,
    on_scrape_spotify: Option<Vec<ImportedTrack>>,
) -> Result<ParsedImport, String> {
    let trimmed = url.trim();
    match detect_platform_from_url(trimmed) {
        Some("youtube") => {
            let pid = extract_youtube_playlist_id(trimmed).ok_or_else(|| {
                "Link YouTube cần chứa mã Playlist (ví dụ: ...?list=PL... hoặc music.youtube.com/playlist?list=...).".to_string()
            })?;
            YouTube::get_playlist_full(inner, &pid).await
        }
        Some("spotify") => {
            let extra = on_scrape_spotify;
            let mut parsed = SpotifyClient::parse_public_link(
                client,
                trimmed,
                spotify_token,
                extra.map(|list| |_pid: String| async move { list }),
            )
            .await?;
            parsed.platform = Some("spotify".to_string());
            Ok(parsed)
        }
        Some("apple_music") => parse_apple_music_link(client, trimmed).await,
        Some("soundcloud") => parse_soundcloud_link(client, trimmed).await,
        _ => Err("Chưa nhận diện được nền tảng từ link này. Hỗ trợ YouTube / YT Music, Spotify, Apple Music và SoundCloud.".to_string()),
    }
}

fn mime_for_audio_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" => "audio/mp4",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "opus" => "audio/ogg",
        "aac" => "audio/aac",
        _ => "audio/mpeg",
    }
}

fn image_ext_from_bytes(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else {
        "jpg"
    }
}

fn collect_audio_files_recursive(path: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    if path.is_file() {
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if SUPPORTED_AUDIO_EXTS
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(ext))
            {
                out.push(path.to_path_buf());
            }
        }
        return;
    }
    if path.is_dir() {
        let Ok(entries) = std::fs::read_dir(path) else {
            return;
        };
        let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        children.sort();
        for child in children {
            collect_audio_files_recursive(&child, depth + 1, out);
        }
    }
}

pub async fn import_local_audio_paths<F>(
    db: &MochyDatabase,
    proxy: &LocalStreamProxy,
    app_data_dir: &Path,
    paths: Vec<String>,
    playlist_name: Option<String>,
    mut on_progress: F,
) -> Result<ImportResult, String>
where
    F: FnMut(ImportProgress),
{
    let mut audio_files: Vec<PathBuf> = Vec::new();
    let mut first_dir_name: Option<String> = None;

    for raw in &paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() && first_dir_name.is_none() {
            first_dir_name = p
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
        }
        collect_audio_files_recursive(&p, 0, &mut audio_files);
    }

    // Deduplicate file paths cleanly
    let mut seen_paths = HashSet::new();
    audio_files.retain(|p| {
        let key = p
            .canonicalize()
            .unwrap_or_else(|_| p.clone())
            .to_string_lossy()
            .to_lowercase();
        seen_paths.insert(key)
    });

    if audio_files.is_empty() {
        return Err("Không tìm thấy file âm thanh hợp lệ (.mp3, .m4a, .flac, .wav, .ogg, .opus, .aac).".to_string());
    }

    let target_playlist_name = playlist_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(first_dir_name)
        .unwrap_or_else(|| "Nhạc trên máy".to_string());

    let covers_dir = app_data_dir.join("local_covers");
    if !covers_dir.exists() {
        let _ = std::fs::create_dir_all(&covers_dir);
    }

    let total = audio_files.len();
    on_progress(ImportProgress {
        phase: "matching".to_string(),
        total,
        current: 0,
        matched: 0,
        current_track: Some("Đang đọc metadata nhạc từ ổ cứng...".to_string()),
        playlist_name: Some(target_playlist_name.clone()),
        error: None,
    });

    let playlist = match db.find_playlist_by_name(&target_playlist_name)? {
        Some(p) => p,
        None => db.create_playlist(
            &target_playlist_name,
            Some("Nhập trực tiếp từ máy tính / USB"),
            None,
            None,
        )?,
    };

    let mut matched = 0usize;
    let mut first_cover_url: Option<String> = None;

    for (idx, file_path) in audio_files.iter().enumerate() {
        let canon = file_path
            .canonicalize()
            .unwrap_or_else(|_| file_path.clone());
        let canon_str = canon.to_string_lossy().to_string();

        let mut hasher = Sha1::new();
        hasher.update(canon_str.as_bytes());
        let hash_hex: String = hasher
            .finalize()
            .iter()
            .take(10)
            .map(|b| format!("{b:02x}"))
            .collect();
        let song_id = format!("local:{hash_hex}");

        let fallback_stem = file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Local Track")
            .trim()
            .to_string();
        let ext = file_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("mp3");
        let mime_type = mime_for_audio_ext(ext).to_string();
        let file_size = std::fs::metadata(file_path).map(|m| m.len()).unwrap_or(0);

        let mut title = fallback_stem.clone();
        let mut artist = String::new();
        let mut album: Option<String> = None;
        let mut duration_sec: i64 = -1;
        let mut cover_path: Option<String> = None;

        if let Ok(probe) = Probe::open(file_path) {
            if let Ok(tagged) = probe.guess_file_type() {
                if let Ok(parsed_file) = tagged.read() {
                    let dur = parsed_file.properties().duration().as_secs();
                    if dur > 0 {
                        duration_sec = dur as i64;
                    }
                    if let Some(tag) = parsed_file.primary_tag().or_else(|| parsed_file.first_tag()) {
                        if let Some(t) = tag.title().filter(|s| !s.trim().is_empty()) {
                            title = t.trim().to_string();
                        }
                        if let Some(a) = tag.artist().filter(|s| !s.trim().is_empty()) {
                            artist = a.trim().to_string();
                        }
                        if let Some(al) = tag.album().filter(|s| !s.trim().is_empty()) {
                            album = Some(al.trim().to_string());
                        }
                        if let Some(pic) = tag.pictures().first() {
                            let bytes = pic.data();
                            if !bytes.is_empty() {
                                let img_ext = image_ext_from_bytes(bytes);
                                let cov_file = covers_dir.join(format!("{hash_hex}.{img_ext}"));
                                if std::fs::write(&cov_file, bytes).is_ok() {
                                    cover_path = Some(cov_file.to_string_lossy().to_string());
                                }
                            }
                        }
                    }
                }
            }
        }

        // Parse "{Title} - {Artist}" filename convention if ID3 artist is missing
        if artist.is_empty() {
            if let Some((left, right)) = fallback_stem.split_once(" - ") {
                if !left.trim().is_empty() && !right.trim().is_empty() {
                    if title == fallback_stem {
                        title = left.trim().to_string();
                    }
                    artist = right.trim().to_string();
                }
            }
        }
        if artist.is_empty() {
            artist = "Nhạc trên máy".to_string();
        }

        let local_cover_url = cover_path
            .as_ref()
            .map(|_| proxy.get_local_cover_url(&song_id));
        if first_cover_url.is_none() && local_cover_url.is_some() {
            first_cover_url = local_cover_url.clone();
        }

        on_progress(ImportProgress {
            phase: "matching".to_string(),
            total,
            current: idx + 1,
            matched,
            current_track: Some(format!("{title} - {artist}")),
            playlist_name: Some(target_playlist_name.clone()),
            error: None,
        });

        let now = now_ms();
        db.upsert_local_file(&LocalFileRecord {
            song_id: song_id.clone(),
            file_path: canon_str,
            mime_type,
            cover_path,
            file_size,
            imported_at: now,
        })?;

        let db_song = DbSong {
            id: song_id.clone(),
            title,
            artists: vec![Artist {
                name: artist,
                id: None,
            }],
            duration: duration_sec,
            thumbnail_url: local_cover_url.clone(),
            thumbnail: local_cover_url,
            album_id: None,
            album_name: album,
            explicit: false,
            year: None,
            liked: false,
            liked_date: None,
            total_play_time: 0,
            in_library: Some(now),
            created_at: now,
        };
        db.upsert_db_song(&db_song)?;
        db.add_song_to_playlist(&playlist.id, &song_id, None)?;
        matched += 1;
    }

    on_progress(ImportProgress {
        phase: "done".to_string(),
        total,
        current: total,
        matched,
        current_track: Some("Hoàn tất!".to_string()),
        playlist_name: Some(target_playlist_name),
        error: None,
    });

    Ok(ImportResult {
        matched,
        total,
        playlist_id: Some(playlist.id),
        playlist_name: Some(playlist.name),
        is_liked: false,
        unmatched_tracks: vec![],
    })
}
