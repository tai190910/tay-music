use crate::innertube::{InnerTube, YouTubeClient};
use crate::models::{LyricsEntry, LyricsResult, ParsedLyrics, WordTimestamp};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tokio::time::Duration;

const MAX_DURATION_DIFF_SEC: f64 = 25.0;
const CJK_MISMATCH_THRESHOLD: f64 = 0.30;

pub struct LyricsUtils;

impl LyricsUtils {
    pub fn clean_title(title: &str) -> String {
        let patterns = [
            r"(?i)\s*\([^)]*(official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster|remix|live|acoustic|version|ver\.?|edit|extended|radio|clean|explicit|lofi|chill|slowed|reverb|speed\s*up|nightcore|cover)[^)]*\)",
            r"(?i)\s*\[[^\]]*(official|video|audio|lyrics?|visualizer|hd|hq|4k|remaster|remix|live|acoustic|version|ver\.?|edit|extended|radio|clean|explicit|lofi|chill|slowed|reverb|speed\s*up|nightcore|cover)[^\]]*\]",
            r"\s*【.*?】",
            r"\s*\|.*$",
            r"(?i)\s*[-–—]\s*(official.*|mv.*|video.*|audio.*|lyrics?.*|lofi.*|chill.*|remix.*|cover.*|slowed.*|reverb.*|acoustic.*|version.*)$",
            r"(?i)\s*\(feat\..*?\)",
            r"(?i)\s*\(ft\..*?\)",
            r"(?i)\s*feat\..*$",
            r"(?i)\s*ft\..*$",
        ];
        let mut cleaned = title.trim().to_string();
        for pat in patterns {
            if let Ok(re) = Regex::new(pat) {
                cleaned = re.replace_all(&cleaned, "").to_string();
            }
        }
        cleaned
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_string()
    }

    pub fn clean_artist(artist: &str) -> String {
        let separators = [
            " & ",
            " and ",
            ", ",
            " x ",
            " X ",
            " feat. ",
            " feat ",
            " ft. ",
            " ft ",
            " featuring ",
            " with ",
        ];
        let mut cleaned = artist.trim().to_string();
        let lower = cleaned.to_lowercase();
        for sep in separators {
            if let Some(idx) = lower.find(&sep.to_lowercase()) {
                if idx > 0 {
                    cleaned = cleaned[..idx].to_string();
                    break;
                }
            }
        }
        cleaned.trim().to_string()
    }

    pub fn build_query_variants(title: &str, artist: &str) -> Vec<(String, String)> {
        let orig_t = title.trim().to_string();
        let orig_a = artist.trim().to_string();
        let clean_t = Self::clean_title(&orig_t);
        let main_a = Self::clean_artist(&orig_a);

        let mut variants: Vec<(String, String)> = Vec::new();
        let mut push_unique = |t: String, a: String| {
            let t = t.trim().to_string();
            let a = a.trim().to_string();
            if t.is_empty() {
                return;
            }
            if !variants
                .iter()
                .any(|(et, ea)| et.eq_ignore_ascii_case(&t) && ea.eq_ignore_ascii_case(&a))
            {
                variants.push((t, a));
            }
        };

        push_unique(orig_t.clone(), orig_a);
        if !clean_t.is_empty() {
            push_unique(clean_t.clone(), main_a);
            push_unique(clean_t, String::new());
        } else {
            push_unique(orig_t, String::new());
        }
        variants
    }

    fn is_cjk_char(ch: char) -> bool {
        matches!(
            ch as u32,
            0x4E00..=0x9FFF
                | 0x3400..=0x4DBF
                | 0xF900..=0xFAFF
                | 0x3040..=0x309F
                | 0x30A0..=0x30FF
                | 0x31F0..=0x31FF
                | 0xAC00..=0xD7AF
                | 0x1100..=0x11FF
        )
    }

    pub fn contains_cjk(text: &str) -> bool {
        text.chars().any(Self::is_cjk_char)
    }

    pub fn cjk_letter_ratio(raw_lyrics: &str) -> f64 {
        static STRIP_TAGS_RE: OnceLock<Regex> = OnceLock::new();
        static META_LINE_RE: OnceLock<Regex> = OnceLock::new();
        let tag_re = STRIP_TAGS_RE.get_or_init(|| {
            Regex::new(r"\[[^\]]+\]|<\d{1,2}:\d{2}(?:\.\d{2,3})?>|\(\d+,\d+,-?\d+\)|\{[^}]+\}")
                .unwrap()
        });
        let meta_re = META_LINE_RE
            .get_or_init(|| Regex::new(r"(?i)^\[(ti|ar|al|by|offset|length|re|ve):").unwrap());

        let mut total_alpha = 0usize;
        let mut cjk_count = 0usize;

        for raw_line in raw_lyrics.lines() {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() || meta_re.is_match(trimmed) {
                continue;
            }
            let text_only = tag_re.replace_all(trimmed, " ");
            for ch in text_only.chars() {
                if ch.is_alphabetic() {
                    total_alpha += 1;
                    if Self::is_cjk_char(ch) {
                        cjk_count += 1;
                    }
                }
            }
        }

        if total_alpha == 0 {
            0.0
        } else {
            cjk_count as f64 / total_alpha as f64
        }
    }

    pub fn passes_language_guard(
        title: &str,
        artist: &str,
        provider: &str,
        raw_lyrics: &str,
    ) -> bool {
        let p_lower = provider.to_lowercase();
        let is_cjk_heavy_provider = p_lower.contains("kugou") || p_lower.contains("netease");
        if !is_cjk_heavy_provider {
            return true;
        }
        if Self::contains_cjk(title) || Self::contains_cjk(artist) {
            return true;
        }
        Self::cjk_letter_ratio(raw_lyrics) <= CJK_MISMATCH_THRESHOLD
    }

    pub fn passes_duration_guard(
        candidate_duration_sec: Option<f64>,
        target_duration_sec: Option<f64>,
    ) -> bool {
        match (candidate_duration_sec, target_duration_sec) {
            (Some(cd), Some(td)) if cd > 0.0 && td > 0.0 => (cd - td).abs() <= MAX_DURATION_DIFF_SEC,
            _ => true,
        }
    }

    fn has_vietnamese_diacritics(text: &str) -> bool {
        text.chars().any(|c| {
            matches!(
                c,
                'ă' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ'
                    | 'â' | 'ấ' | 'ầ' | 'ẩ' | 'ẫ' | 'ậ'
                    | 'đ' | 'Đ'
                    | 'ê' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ'
                    | 'ô' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ'
                    | 'ơ' | 'ớ' | 'ờ' | 'ở' | 'ỡ' | 'ợ'
                    | 'ư' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự'
            )
        })
    }

    fn format_lrc_timestamp(ms: i64) -> String {
        let clamped = ms.max(0);
        let mins = clamped / 60_000;
        let secs = (clamped % 60_000) / 1000;
        let centis = (clamped % 1000) / 10;
        format!("[{mins:02}:{secs:02}.{centis:02}]")
    }

    pub fn parse_youtube_json3_to_lrc(body: &str) -> Option<String> {
        let data: Value = serde_json::from_str(body).ok()?;
        let events = data.get("events")?.as_array()?;
        let mut lines = Vec::new();
        let mut last_line = String::new();

        for ev in events {
            let start_ms = ev.get("tStartMs").and_then(|v| v.as_i64())?;
            let Some(segs) = ev.get("segs").and_then(|v| v.as_array()) else {
                continue;
            };
            let raw_text: String = segs
                .iter()
                .filter_map(|s| s.get("utf8").and_then(|v| v.as_str()))
                .collect::<Vec<_>>()
                .join("");
            let decoded = Self::decode_html_entities(&raw_text)
                .replace(['\r', '\n'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let trimmed = decoded.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed == last_line {
                continue;
            }
            last_line = trimmed.to_string();
            lines.push(format!("{} {trimmed}", Self::format_lrc_timestamp(start_ms)));
        }

        if lines.len() < 2 {
            return None;
        }
        Some(lines.join("\n"))
    }

    pub fn parse_youtube_xml_to_lrc(body: &str) -> Option<String> {
        static TEXT_RE: OnceLock<Regex> = OnceLock::new();
        static TAG_RE: OnceLock<Regex> = OnceLock::new();
        let text_re = TEXT_RE.get_or_init(|| {
            Regex::new(r#"(?s)<text\s+[^>]*start="([0-9]+(?:\.[0-9]+)?)"[^>]*>(.*?)</text>"#)
                .unwrap()
        });
        let tag_re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());

        let mut lines = Vec::new();
        let mut last_line = String::new();
        for caps in text_re.captures_iter(body) {
            let start_sec: f64 = caps[1].parse().unwrap_or(0.0);
            let inner = tag_re.replace_all(&caps[2], " ");
            let decoded = Self::decode_html_entities(&inner)
                .replace(['\r', '\n'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let trimmed = decoded.trim();
            if trimmed.is_empty() || trimmed == last_line {
                continue;
            }
            last_line = trimmed.to_string();
            let ms = (start_sec * 1000.0).round() as i64;
            lines.push(format!("{} {trimmed}", Self::format_lrc_timestamp(ms)));
        }
        if lines.len() < 2 {
            return None;
        }
        Some(lines.join("\n"))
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

    fn parse_timestamp(min_str: &str, sec_str: &str, ms_str: &str) -> i64 {
        let min: i64 = min_str.parse().unwrap_or(0);
        let sec: i64 = sec_str.parse().unwrap_or(0);
        let mut ms: i64 = ms_str.parse().unwrap_or(0);
        if ms_str.len() == 2 {
            ms *= 10;
        }
        min * 60000 + sec * 1000 + ms
    }

    pub fn parse_lyrics(raw_lrc: &str) -> ParsedLyrics {
        if raw_lrc.trim().is_empty() {
            return ParsedLyrics {
                lines: vec![],
                is_synced: false,
                raw: raw_lrc.to_string(),
            };
        }

        let unescaped = raw_lrc
            .trim()
            .trim_start_matches('"')
            .trim_end_matches('"')
            .replace("\\n", "\n")
            .replace("\\r", "\r")
            .replace("\\t", "\t")
            .replace("\\\\", "\\");

        let decoded = Self::decode_html_entities(&unescaped);
        let raw_lines: Vec<String> = decoded
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty() && !l.starts_with("[offset:"))
            .collect();

        static YRC_CHECK_RE: OnceLock<Regex> = OnceLock::new();
        let yrc_re = YRC_CHECK_RE.get_or_init(|| Regex::new(r"^\[\d+,\d+\]\(\d+,\d+,-?\d+\)").unwrap());
        if raw_lines.iter().any(|l| yrc_re.is_match(l)) {
            let yrc_entries = Self::parse_yrc(&raw_lines);
            if !yrc_entries.is_empty() {
                return ParsedLyrics {
                    lines: yrc_entries,
                    is_synced: true,
                    raw: raw_lrc.to_string(),
                };
            }
        }

        static META_RE: OnceLock<Regex> = OnceLock::new();
        static LRC_LINE_RE: OnceLock<Regex> = OnceLock::new();
        static TS_TAG_RE: OnceLock<Regex> = OnceLock::new();
        static WORD_SYNC_RE: OnceLock<Regex> = OnceLock::new();
        static WORD_CLEAN_RE: OnceLock<Regex> = OnceLock::new();
        static AGENT_RE: OnceLock<Regex> = OnceLock::new();
        static BG_RE: OnceLock<Regex> = OnceLock::new();

        let meta_re = META_RE.get_or_init(|| Regex::new(r"(?i)^\[(ti|ar|al|by|offset|length|re|ve):").unwrap());
        let lrc_line_re = LRC_LINE_RE.get_or_init(|| Regex::new(r"^((?:\[\d{1,2}:\d{2}(?:\.\d{2,3})?\]\s*)+)(.*)$").unwrap());
        let ts_tag_re = TS_TAG_RE.get_or_init(|| Regex::new(r"\[(\d{1,2}):(\d{2})(?:\.(\d{2,3}))?\]").unwrap());
        let word_sync_re = WORD_SYNC_RE.get_or_init(|| Regex::new(r"<(\d{1,2}):(\d{2})(?:\.(\d{2,3}))?>\s*([^<]+)").unwrap());
        let word_clean_re = WORD_CLEAN_RE.get_or_init(|| Regex::new(r"<\d{1,2}:\d{2}(?:\.\d{2,3})?>").unwrap());
        let agent_re = AGENT_RE.get_or_init(|| Regex::new(r"\{agent:([^}]+)\}").unwrap());
        let bg_re = BG_RE.get_or_init(|| Regex::new(r"^\{bg\}\s*").unwrap());

        let mut entries: Vec<LyricsEntry> = Vec::new();
        let mut has_timestamp = false;

        for line in &raw_lines {
            if meta_re.is_match(line) {
                continue;
            }
            if let Some(caps) = lrc_line_re.captures(line) {
                has_timestamp = true;
                let time_header = &caps[1];
                let mut line_text = caps[2].trim().to_string();

                let mut agent: Option<String> = None;
                if let Some(acaps) = agent_re.captures(&line_text) {
                    agent = Some(acaps[1].to_string());
                    line_text = agent_re.replace(&line_text, "").trim().to_string();
                }

                let mut is_background = false;
                if bg_re.is_match(&line_text) {
                    is_background = true;
                    line_text = bg_re.replace(&line_text, "").to_string();
                }

                let word_caps: Vec<_> = word_sync_re.captures_iter(&line_text).collect();
                let mut words: Option<Vec<WordTimestamp>> = None;
                if !word_caps.is_empty() {
                    let mut w_list = Vec::with_capacity(word_caps.len());
                    for (i, wm) in word_caps.iter().enumerate() {
                        let start = Self::parse_timestamp(
                            &wm[1],
                            &wm[2],
                            wm.get(3).map(|m| m.as_str()).unwrap_or("0"),
                        );
                        let w_text = wm[4].trim().to_string();
                        let end = if i + 1 < word_caps.len() {
                            let next = &word_caps[i + 1];
                            Self::parse_timestamp(
                                &next[1],
                                &next[2],
                                next.get(3).map(|m| m.as_str()).unwrap_or("0"),
                            )
                        } else {
                            start + 500
                        };
                        w_list.push(WordTimestamp {
                            text: w_text,
                            start_time: start,
                            end_time: end,
                        });
                    }
                    words = Some(w_list);
                    let cleaned = word_clean_re.replace_all(&line_text, "");
                    line_text = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
                }

                for tc in ts_tag_re.captures_iter(time_header) {
                    let t = Self::parse_timestamp(
                        &tc[1],
                        &tc[2],
                        tc.get(3).map(|m| m.as_str()).unwrap_or("0"),
                    );
                    entries.push(LyricsEntry {
                        time: t,
                        text: line_text.clone(),
                        words: words.clone(),
                        agent: agent.clone(),
                        is_background: if is_background { Some(true) } else { None },
                    });
                }
            } else if !line.is_empty() {
                entries.push(LyricsEntry {
                    time: 0,
                    text: line.clone(),
                    words: None,
                    agent: None,
                    is_background: None,
                });
            }
        }

        if has_timestamp {
            entries.sort_by_key(|e| e.time);
        }

        ParsedLyrics {
            lines: entries,
            is_synced: has_timestamp,
            raw: raw_lrc.to_string(),
        }
    }

    fn parse_yrc(raw_lines: &[String]) -> Vec<LyricsEntry> {
        static LINE_RE: OnceLock<Regex> = OnceLock::new();
        static WORD_RE: OnceLock<Regex> = OnceLock::new();
        let line_re = LINE_RE.get_or_init(|| Regex::new(r"^\[(\d+),(\d+)\](.*)$").unwrap());
        let word_re = WORD_RE.get_or_init(|| Regex::new(r"\((\d+),(\d+),-?\d+\)([^(]*)").unwrap());

        let mut entries = Vec::new();
        for raw in raw_lines {
            let Some(caps) = line_re.captures(raw) else {
                continue;
            };
            let line_start: i64 = caps[1].parse().unwrap_or(0);
            let content = &caps[3];
            let mut words = Vec::new();

            for wc in word_re.captures_iter(content) {
                let w_start: i64 = wc[1].parse().unwrap_or(0);
                let w_dur: i64 = wc[2].parse().unwrap_or(0);
                let w_text = wc[3].to_string();
                words.push(WordTimestamp {
                    text: w_text,
                    start_time: w_start,
                    end_time: w_start + w_dur,
                });
            }

            let full_text: String = words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join("");
            entries.push(LyricsEntry {
                time: line_start,
                text: full_text.trim().to_string(),
                words: if words.is_empty() { None } else { Some(words) },
                agent: None,
                is_background: None,
            });
        }
        entries.sort_by_key(|e| e.time);
        entries
    }
}

pub struct LyricsHelper;

fn lyrics_cache() -> &'static Mutex<HashMap<String, LyricsResult>> {
    static CACHE: OnceLock<Mutex<HashMap<String, LyricsResult>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

impl LyricsHelper {
    fn build_valid_result(
        provider: &str,
        raw: Option<String>,
        title: &str,
        artist: &str,
    ) -> Option<LyricsResult> {
        let raw = raw?;
        if raw.trim().is_empty() {
            return None;
        }
        if !LyricsUtils::passes_language_guard(title, artist, provider, &raw) {
            log::info!(
                "[Lyrics] Language Mismatch Guard rejected '{provider}' for \"{title}\" - \"{artist}\""
            );
            return None;
        }
        let parsed = LyricsUtils::parse_lyrics(&raw);
        if parsed.lines.is_empty() {
            return None;
        }
        Some(LyricsResult {
            provider: provider.to_string(),
            lyrics: raw,
            parsed,
        })
    }

    pub async fn get_lyrics(
        client: &Client,
        inner: Option<&InnerTube>,
        title: &str,
        artist: &str,
        duration: Option<f64>,
        video_id: Option<&str>,
    ) -> Option<LyricsResult> {
        let cache_key = if let Some(vid) = video_id.filter(|v| !v.is_empty()) {
            format!("{}::{}::{}", vid, title.to_lowercase(), artist.to_lowercase())
        } else {
            format!("{}:::{}", artist.to_lowercase(), title.to_lowercase())
        };

        if let Ok(guard) = lyrics_cache().lock() {
            if let Some(cached) = guard.get(&cache_key) {
                if LyricsUtils::passes_language_guard(
                    title,
                    artist,
                    &cached.provider,
                    &cached.lyrics,
                ) {
                    return Some(cached.clone());
                }
            }
        }

        let target_dur = duration.filter(|d| *d > 0.0);

        // Priority:
        // 1. LrcLib (synced LRC primary)
        if let Some(res) = Self::build_valid_result(
            "LrcLib",
            Self::fetch_lrclib(client, title, artist, target_dur).await,
            title,
            artist,
        ) {
            Self::store_cache(cache_key, &res);
            return Some(res);
        }

        // 2. YouTube Captions / TimedText
        if let (Some(inn), Some(vid)) = (inner, video_id) {
            if let Some(res) = Self::build_valid_result(
                "YouTube Captions",
                Self::fetch_youtube_captions(client, inn, title, artist, vid).await,
                title,
                artist,
            ) {
                Self::store_cache(cache_key, &res);
                return Some(res);
            }

            // 3. YouTube Music Official Lyrics
            if let Some(res) = Self::build_valid_result(
                "YouTube Music",
                Self::fetch_ytm_official_lyrics(inn, vid).await,
                title,
                artist,
            ) {
                Self::store_cache(cache_key, &res);
                return Some(res);
            }
        }

        // 4. SimpMusic API (indexed by videoId)
        if let Some(vid) = video_id {
            if let Some(res) = Self::build_valid_result(
                "SimpMusic",
                Self::fetch_simpmusic(client, vid, target_dur).await,
                title,
                artist,
            ) {
                Self::store_cache(cache_key, &res);
                return Some(res);
            }
        }

        // 5. NetEase Cloud Music (subject to Language Mismatch Guard)
        if let Some(res) = Self::build_valid_result(
            "NetEase",
            Self::fetch_netease(client, title, artist, target_dur).await,
            title,
            artist,
        ) {
            Self::store_cache(cache_key, &res);
            return Some(res);
        }

        // 6. KuGou (lowest priority + Language Mismatch Guard)
        if let Some(res) = Self::build_valid_result(
            "KuGou",
            Self::fetch_kugou(client, title, artist, target_dur).await,
            title,
            artist,
        ) {
            Self::store_cache(cache_key, &res);
            return Some(res);
        }

        None
    }

    pub async fn get_all_lyrics_sources(
        client: &Client,
        inner: Option<&InnerTube>,
        title: &str,
        artist: &str,
        duration: Option<f64>,
        video_id: Option<&str>,
    ) -> Vec<LyricsResult> {
        let target_dur = duration.filter(|d| *d > 0.0);

        let (lrc_raw, yt_cap_raw, ytm_raw, simp_raw, netease_raw, kugou_raw) = tokio::join!(
            Self::fetch_lrclib(client, title, artist, target_dur),
            async {
                match (inner, video_id) {
                    (Some(inn), Some(vid)) => {
                        Self::fetch_youtube_captions(client, inn, title, artist, vid).await
                    }
                    _ => None,
                }
            },
            async {
                match (inner, video_id) {
                    (Some(inn), Some(vid)) => Self::fetch_ytm_official_lyrics(inn, vid).await,
                    _ => None,
                }
            },
            async {
                match video_id {
                    Some(vid) => Self::fetch_simpmusic(client, vid, target_dur).await,
                    None => None,
                }
            },
            Self::fetch_netease(client, title, artist, target_dur),
            Self::fetch_kugou(client, title, artist, target_dur),
        );

        let ordered = [
            ("LrcLib", lrc_raw),
            ("YouTube Captions", yt_cap_raw),
            ("YouTube Music", ytm_raw),
            ("SimpMusic", simp_raw),
            ("NetEase", netease_raw),
            ("KuGou", kugou_raw),
        ];

        ordered
            .into_iter()
            .filter_map(|(name, raw)| Self::build_valid_result(name, raw, title, artist))
            .collect()
    }

    fn store_cache(key: String, res: &LyricsResult) {
        if let Ok(mut guard) = lyrics_cache().lock() {
            guard.insert(key, res.clone());
        }
    }

    async fn fetch_youtube_captions(
        client: &Client,
        inner: &InnerTube,
        title: &str,
        artist: &str,
        video_id: &str,
    ) -> Option<String> {
        let vid = video_id.trim();
        if vid.len() != 11 {
            return None;
        }

        let mut tracks: Vec<Value> = Vec::new();
        for yt_client in [YouTubeClient::web_youtube(), YouTubeClient::web_remix()] {
            if let Ok(resp) = inner.player(&yt_client, vid, None, None, None).await {
                if let Some(arr) = resp
                    .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
                    .and_then(|v| v.as_array())
                {
                    if !arr.is_empty() {
                        tracks = arr.clone();
                        break;
                    }
                }
            }
        }
        if tracks.is_empty() {
            return None;
        }

        let wants_vi = LyricsUtils::has_vietnamese_diacritics(title)
            || LyricsUtils::has_vietnamese_diacritics(artist);

        let mut scored: Vec<(i32, &Value)> = tracks
            .iter()
            .filter_map(|t| {
                let base_url = t.get("baseUrl").and_then(|v| v.as_str())?;
                if base_url.is_empty() {
                    return None;
                }
                let lang = t
                    .get("languageCode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let is_asr = t.get("kind").and_then(|v| v.as_str()) == Some("asr");

                let mut score: i32 = 0;
                // Strictly prefer manual captions over auto-generated ASR
                if !is_asr {
                    score += 100;
                }
                if lang.starts_with("vi") {
                    score += if wants_vi { 60 } else { 40 };
                } else if lang.starts_with("en") {
                    score += if wants_vi { 20 } else { 35 };
                } else if !is_asr {
                    // Any non-ASR track is often the track's native lyrics language
                    score += 30;
                }
                Some((score, t))
            })
            .collect();

        scored.sort_by(|a, b| b.0.cmp(&a.0));
        let chosen = scored.first()?.1;
        let base_url = chosen.get("baseUrl")?.as_str()?;

        let json3_url = if base_url.contains("fmt=") {
            base_url.to_string()
        } else if base_url.contains('?') {
            format!("{base_url}&fmt=json3")
        } else {
            format!("{base_url}?fmt=json3")
        };

        if let Ok(res) = client.get(&json3_url).timeout(Duration::from_secs(6)).send().await {
            if res.status().is_success() {
                if let Ok(text) = res.text().await {
                    if let Some(lrc) = LyricsUtils::parse_youtube_json3_to_lrc(&text) {
                        return Some(lrc);
                    }
                    if let Some(lrc) = LyricsUtils::parse_youtube_xml_to_lrc(&text) {
                        return Some(lrc);
                    }
                }
            }
        }

        if let Ok(res) = client.get(base_url).timeout(Duration::from_secs(6)).send().await {
            if res.status().is_success() {
                if let Ok(text) = res.text().await {
                    if let Some(lrc) = LyricsUtils::parse_youtube_xml_to_lrc(&text) {
                        return Some(lrc);
                    }
                }
            }
        }

        None
    }

    async fn fetch_ytm_official_lyrics(inner: &InnerTube, video_id: &str) -> Option<String> {
        let vid = video_id.trim();
        if vid.len() != 11 {
            return None;
        }
        let next_data = inner.next(&YouTubeClient::web_remix(), vid).await.ok()?;
        let tabs = next_data
            .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs")
            .and_then(|v| v.as_array())?;

        let mut lyrics_browse_id: Option<String> = None;
        for tab in tabs {
            if let Some(bid) = tab
                .pointer("/tabRenderer/endpoint/browseEndpoint/browseId")
                .and_then(|v| v.as_str())
            {
                if bid.starts_with("MPLYt_") {
                    lyrics_browse_id = Some(bid.to_string());
                    break;
                }
            }
        }

        let bid = lyrics_browse_id?;
        let browse_data = inner
            .browse(&YouTubeClient::web_remix(), Some(&bid), None, None, false)
            .await
            .ok()?;

        let runs = browse_data
            .pointer("/contents/sectionListRenderer/contents/0/musicDescriptionShelfRenderer/description/runs")
            .and_then(|v| v.as_array())?;
        let text: String = runs
            .iter()
            .filter_map(|r| r.get("text").and_then(|v| v.as_str()))
            .collect::<Vec<_>>()
            .join("");

        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }

    async fn fetch_simpmusic(
        client: &Client,
        video_id: &str,
        target_dur: Option<f64>,
    ) -> Option<String> {
        let vid = video_id.trim();
        if vid.len() != 11 {
            return None;
        }

        for url in [
            format!("https://api-lyrics.simpmusic.org/v1/{vid}"),
            format!("https://api-lyrics.simpmusic.org/v1/lyrics/{vid}"),
        ] {
            let Ok(res) = client
                .get(&url)
                .header("Accept", "application/json")
                .timeout(Duration::from_secs(5))
                .send()
                .await
            else {
                continue;
            };
            if !res.status().is_success() {
                continue;
            }
            let Ok(data) = res.json::<Value>().await else {
                continue;
            };

            let items: Vec<&Value> = if let Some(arr) = data.get("data").and_then(|v| v.as_array())
            {
                arr.iter().collect()
            } else if let Some(obj) = data.get("data").filter(|v| v.is_object()) {
                vec![obj]
            } else if data.is_object() {
                vec![&data]
            } else {
                vec![]
            };

            for item in items {
                let dur_sec = item.get("duration").and_then(|v| v.as_f64()).map(|d| {
                    if d > 1000.0 {
                        d / 1000.0
                    } else {
                        d
                    }
                });
                if !LyricsUtils::passes_duration_guard(dur_sec, target_dur) {
                    continue;
                }
                let text = item
                    .get("syncedLyrics")
                    .or_else(|| item.get("synced"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        item.get("plainLyric")
                            .or_else(|| item.get("plainLyrics"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                    });
                if let Some(raw) = text {
                    return Some(raw.to_string());
                }
            }
        }
        None
    }

    async fn fetch_lrclib(
        client: &Client,
        title: &str,
        artist: &str,
        target_dur: Option<f64>,
    ) -> Option<String> {
        let variants = LyricsUtils::build_query_variants(title, artist);
        let mut tracks: Vec<Value> = Vec::new();

        for (t_q, a_q) in &variants {
            if !a_q.is_empty() {
                tracks = Self::lrclib_search(
                    client,
                    &[("track_name", t_q.as_str()), ("artist_name", a_q.as_str())],
                )
                .await;
                if !tracks.is_empty() {
                    break;
                }
                let combined = format!("{a_q} {t_q}");
                tracks = Self::lrclib_search(client, &[("q", combined.as_str())]).await;
                if !tracks.is_empty() {
                    break;
                }
            }
            tracks = Self::lrclib_search(client, &[("track_name", t_q.as_str())]).await;
            if !tracks.is_empty() {
                break;
            }
            tracks = Self::lrclib_search(client, &[("q", t_q.as_str())]).await;
            if !tracks.is_empty() {
                break;
            }
        }

        if tracks.is_empty() {
            return None;
        }

        let candidates: Vec<&Value> = tracks
            .iter()
            .filter(|t| {
                let has_lyrics = t.get("syncedLyrics").and_then(|v| v.as_str()).is_some()
                    || t.get("plainLyrics").and_then(|v| v.as_str()).is_some();
                let dur = t.get("duration").and_then(|d| d.as_f64());
                has_lyrics && LyricsUtils::passes_duration_guard(dur, target_dur)
            })
            .collect();
        if candidates.is_empty() {
            return None;
        }

        let picked = if let Some(td) = target_dur {
            candidates
                .iter()
                .find(|t| {
                    t.get("syncedLyrics").and_then(|v| v.as_str()).is_some()
                        && t.get("duration")
                            .and_then(|d| d.as_f64())
                            .map(|d| (d - td).abs() <= 4.0)
                            .unwrap_or(false)
                })
                .or_else(|| {
                    candidates
                        .iter()
                        .filter(|t| t.get("syncedLyrics").and_then(|v| v.as_str()).is_some())
                        .min_by(|a, b| {
                            let da = (a.get("duration").and_then(|d| d.as_f64()).unwrap_or(9999.0) - td).abs();
                            let db = (b.get("duration").and_then(|d| d.as_f64()).unwrap_or(9999.0) - td).abs();
                            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                        })
                })
                .or_else(|| {
                    candidates.iter().min_by(|a, b| {
                        let da = (a.get("duration").and_then(|d| d.as_f64()).unwrap_or(9999.0) - td).abs();
                        let db = (b.get("duration").and_then(|d| d.as_f64()).unwrap_or(9999.0) - td).abs();
                        da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                    })
                })
                .copied()
        } else {
            candidates
                .iter()
                .find(|t| t.get("syncedLyrics").and_then(|v| v.as_str()).is_some())
                .or_else(|| candidates.first())
                .copied()
        }?;

        picked
            .get("syncedLyrics")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                picked
                    .get("plainLyrics")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
            })
            .map(|s| s.to_string())
    }

    async fn lrclib_search(client: &Client, params: &[(&str, &str)]) -> Vec<Value> {
        let Ok(mut url) = url::Url::parse("https://lrclib.net/api/search") else {
            return vec![];
        };
        {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in params {
                if !v.is_empty() {
                    pairs.append_pair(k, v);
                }
            }
        }
        let Ok(res) = client
            .get(url)
            .header(
                "User-Agent",
                "Tay-Music (+https://github.com/tai190910/tay-music)",
            )
            .timeout(Duration::from_secs(6))
            .send()
            .await
        else {
            return vec![];
        };
        if !res.status().is_success() {
            return vec![];
        }
        res.json::<Vec<Value>>().await.unwrap_or_default()
    }

    async fn fetch_netease(
        client: &Client,
        title: &str,
        artist: &str,
        target_dur: Option<f64>,
    ) -> Option<String> {
        for (t_q, a_q) in LyricsUtils::build_query_variants(title, artist) {
            let query = if a_q.is_empty() {
                t_q
            } else {
                format!("{t_q} {a_q}")
            };
            let search_url = format!(
                "https://music.163.com/api/search/get?s={}&type=1&limit=8",
                urlencoding::encode(&query)
            );

            let Ok(search_res) = client
                .get(&search_url)
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                )
                .header("Referer", "https://music.163.com/")
                .timeout(Duration::from_secs(6))
                .send()
                .await
            else {
                continue;
            };
            if !search_res.status().is_success() {
                continue;
            }
            let Ok(data) = search_res.json::<Value>().await else {
                continue;
            };
            let Some(songs) = data.pointer("/result/songs").and_then(|v| v.as_array()) else {
                continue;
            };
            if songs.is_empty() {
                continue;
            }

            let matching_songs: Vec<&Value> = songs
                .iter()
                .filter(|s| {
                    let dur_sec = s
                        .get("duration")
                        .and_then(|d| d.as_f64())
                        .map(|ms| (ms / 1000.0).round());
                    LyricsUtils::passes_duration_guard(dur_sec, target_dur)
                })
                .collect();

            for cand in matching_songs {
                let Some(song_id) = cand.get("id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let lyric_url =
                    format!("https://music.163.com/api/song/lyric?id={song_id}&lv=1&yv=1");
                let Ok(lyric_res) = client
                    .get(&lyric_url)
                    .header(
                        "User-Agent",
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    )
                    .header("Referer", "https://music.163.com/")
                    .timeout(Duration::from_secs(6))
                    .send()
                    .await
                else {
                    continue;
                };
                if !lyric_res.status().is_success() {
                    continue;
                }
                let Ok(lyric_data) = lyric_res.json::<Value>().await else {
                    continue;
                };
                let raw_opt = lyric_data
                    .pointer("/yrc/lyric")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        lyric_data
                            .pointer("/lrc/lyric")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                    });
                if let Some(raw) = raw_opt {
                    if LyricsUtils::passes_language_guard(title, artist, "NetEase", raw) {
                        return Some(raw.to_string());
                    }
                }
            }
        }
        None
    }

    async fn fetch_kugou(
        client: &Client,
        title: &str,
        artist: &str,
        target_dur: Option<f64>,
    ) -> Option<String> {
        for (t_q, a_q) in LyricsUtils::build_query_variants(title, artist) {
            let keyword = if a_q.is_empty() {
                t_q
            } else {
                format!("{t_q} - {a_q}")
            };

            let search_url = format!(
                "https://mobileservice.kugou.com/api/v3/search/song?version=9108&plat=0&pagesize=8&showtype=0&keyword={}",
                urlencoding::encode(&keyword)
            );
            let Ok(search_res) = client
                .get(&search_url)
                .timeout(Duration::from_secs(5))
                .send()
                .await
            else {
                continue;
            };
            if !search_res.status().is_success() {
                continue;
            }
            let Ok(search_data) = search_res.json::<Value>().await else {
                continue;
            };
            let songs = search_data
                .pointer("/data/info")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let mut pairs: Vec<(String, String)> = Vec::new();
            for song in &songs {
                let dur_sec = song.get("duration").and_then(|d| d.as_f64());
                if !LyricsUtils::passes_duration_guard(dur_sec, target_dur) {
                    continue;
                }
                if let Some(hash) = song.get("hash").and_then(|h| h.as_str()) {
                    let url = format!(
                        "https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash={hash}"
                    );
                    if let Ok(r) = client.get(&url).timeout(Duration::from_secs(5)).send().await {
                        if let Ok(d) = r.json::<Value>().await {
                            if let Some(c) = d
                                .pointer("/candidates")
                                .and_then(|v| v.as_array())
                                .and_then(|a| a.first())
                            {
                                let cid = c
                                    .get("id")
                                    .map(|v| v.to_string().trim_matches('"').to_string())
                                    .unwrap_or_default();
                                let key = c
                                    .get("accesskey")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                if !cid.is_empty() && !key.is_empty() {
                                    pairs.push((cid, key));
                                }
                            }
                        }
                    }
                }
            }

            if pairs.is_empty() {
                let dur_param = target_dur
                    .map(|td| format!("&duration={}", (td * 1000.0).round() as i64))
                    .unwrap_or_default();
                let url = format!(
                    "https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword={}{dur_param}",
                    urlencoding::encode(&keyword)
                );
                if let Ok(r) = client.get(&url).timeout(Duration::from_secs(5)).send().await {
                    if let Ok(d) = r.json::<Value>().await {
                        if let Some(cands) = d.pointer("/candidates").and_then(|v| v.as_array()) {
                            for c in cands.iter().take(2) {
                                let cid = c
                                    .get("id")
                                    .map(|v| v.to_string().trim_matches('"').to_string())
                                    .unwrap_or_default();
                                let key = c
                                    .get("accesskey")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                if !cid.is_empty() && !key.is_empty() {
                                    pairs.push((cid, key));
                                }
                            }
                        }
                    }
                }
            }

            for (id, accesskey) in pairs {
                let dl_url = format!(
                    "https://lyrics.kugou.com/download?fmt=lrc&charset=utf8&client=pc&ver=1&id={id}&accesskey={accesskey}"
                );
                let Ok(dl_res) = client
                    .get(&dl_url)
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await
                else {
                    continue;
                };
                if !dl_res.status().is_success() {
                    continue;
                }
                let Ok(dl_data) = dl_res.json::<Value>().await else {
                    continue;
                };
                let Some(content_b64) = dl_data.get("content").and_then(|v| v.as_str()) else {
                    continue;
                };
                let Ok(decoded_bytes) = BASE64.decode(content_b64) else {
                    continue;
                };
                if let Ok(text) = String::from_utf8(decoded_bytes) {
                    if LyricsUtils::passes_language_guard(title, artist, "KuGou", &text) {
                        return Some(text);
                    }
                }
            }
        }
        None
    }
}
