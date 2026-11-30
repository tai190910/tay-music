use crate::db::{now_ms, MochyDatabase};
use crate::innertube::{InnerTube, YTPlayerUtils, USER_AGENT_WEB};
use crate::lyrics::LyricsHelper;
use crate::models::{DownloadProgressEvent, DownloadedTrack, LyricsResult, PlaybackData, StorageInfo};
use crate::proxy::{safe_track_stem, with_rn_param, LocalStreamProxy};
use crate::soundcloud;
use futures_util::StreamExt;
use reqwest::{header, Client};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::sync::{RwLock, Semaphore};
use tokio::time::{sleep, Duration};
use url::Url;

pub const META_DIR_NAME: &str = ".meta";
pub const INDEX_FILE_NAME: &str = "downloads_index.json";
const MAX_CONCURRENT_DOWNLOADS: usize = 2;
const CHUNK_SIZE: u64 = 512 * 1024; // 512 KB

const FFMPEG_DOWNLOAD_URLS: [&str; 2] = [
    "https://github.com/ffbinaries/ffbinaries-prebuilt/releases/download/v6.1/ffmpeg-6.1-win-64.zip",
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
];

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDownloadEntry {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub duration: Option<i64>,
    pub file_name: String,
    #[serde(default)]
    pub file_path: Option<String>,
    pub mime_type: String,
    #[serde(default)]
    pub cover_file: Option<String>,
    #[serde(default)]
    pub lyrics_file: Option<String>,
    pub file_size: u64,
    pub downloaded_at: i64,
    #[serde(default)]
    pub source_thumbnail: Option<String>,
}

struct ActiveCancelGuard {
    video_id: String,
    flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl Drop for ActiveCancelGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.flags.lock() {
            map.remove(&self.video_id);
        }
    }
}

pub struct DownloadManager {
    downloads_dir: Arc<RwLock<PathBuf>>,
    app_data_dir: PathBuf,
    index: Arc<RwLock<HashMap<String, StoredDownloadEntry>>>,
    semaphore: Arc<Semaphore>,
    cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    ffmpeg_install_lock: Arc<tokio::sync::Mutex<()>>,
}

impl DownloadManager {
    pub fn new(initial_dir: PathBuf, app_data_dir: PathBuf) -> Self {
        if !initial_dir.exists() {
            let _ = std::fs::create_dir_all(&initial_dir);
        }
        let initial_index = Self::load_index_from_disk(&initial_dir);
        Self {
            downloads_dir: Arc::new(RwLock::new(initial_dir)),
            app_data_dir,
            index: Arc::new(RwLock::new(initial_index)),
            semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_DOWNLOADS)),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
            ffmpeg_install_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    pub fn downloads_dir_handle(&self) -> Arc<RwLock<PathBuf>> {
        self.downloads_dir.clone()
    }

    pub fn app_data_dir(&self) -> &Path {
        &self.app_data_dir
    }

    /// Create `.meta/` inside `downloads_dir` and mark it hidden on Windows
    /// so users see only clean `.mp3` files in Windows Explorer.
    pub fn ensure_meta_dir(downloads_dir: &Path) -> Result<PathBuf, String> {
        let meta_dir = downloads_dir.join(META_DIR_NAME);
        if !meta_dir.exists() {
            std::fs::create_dir_all(&meta_dir).map_err(|e| e.to_string())?;
        }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::core::PCWSTR;
            use windows::Win32::Storage::FileSystem::{
                GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN,
                FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
            };

            let wide: Vec<u16> = meta_dir
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            unsafe {
                let attrs = GetFileAttributesW(PCWSTR(wide.as_ptr()));
                if attrs == INVALID_FILE_ATTRIBUTES {
                    let _ = SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_ATTRIBUTE_HIDDEN);
                } else if (attrs & FILE_ATTRIBUTE_HIDDEN.0) == 0 {
                    let _ = SetFileAttributesW(
                        PCWSTR(wide.as_ptr()),
                        FILE_FLAGS_AND_ATTRIBUTES(attrs | FILE_ATTRIBUTE_HIDDEN.0),
                    );
                }
            }
        }
        Ok(meta_dir)
    }

    pub fn sanitize_filename_component(input: &str) -> String {
        let mut cleaned = String::with_capacity(input.len());
        let mut last_space = true;
        for ch in input.chars() {
            let replaced = match ch {
                '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
                c if (c as u32) < 0x20 || c == '\x7f' => ' ',
                c if c.is_whitespace() => ' ',
                c => c,
            };
            if replaced == ' ' {
                if !last_space {
                    cleaned.push(' ');
                    last_space = true;
                }
            } else {
                cleaned.push(replaced);
                last_space = false;
            }
        }
        let mut trimmed = cleaned
            .trim_matches(|c: char| c == ' ' || c == '.')
            .to_string();
        if trimmed.is_empty() {
            return String::new();
        }
        let upper = trimmed.to_ascii_uppercase();
        let is_reserved = matches!(
            upper.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        );
        if is_reserved {
            trimmed.push('_');
        }
        trimmed
    }

    pub fn build_unique_mp3_filename(
        dir: &Path,
        index: &HashMap<String, StoredDownloadEntry>,
        video_id: &str,
        title: &str,
        artist: &str,
    ) -> String {
        let clean_title = Self::sanitize_filename_component(title);
        let clean_artist = Self::sanitize_filename_component(artist);
        let ignore_artist = clean_artist.is_empty()
            || clean_artist.eq_ignore_ascii_case("Nghệ sĩ chưa rõ")
            || clean_artist.eq_ignore_ascii_case("Unknown")
            || clean_artist.eq_ignore_ascii_case("Unknown Artist");

        let raw_base = if !clean_title.is_empty() && !ignore_artist {
            format!("{clean_title} - {clean_artist}")
        } else if !clean_title.is_empty() {
            clean_title
        } else if !ignore_artist {
            clean_artist
        } else {
            safe_track_stem(video_id).unwrap_or_else(|| "Tay Music Track".to_string())
        };

        let mut base: String = raw_base.chars().take(140).collect();
        base = base
            .trim_matches(|c: char| c == ' ' || c == '.')
            .to_string();
        if base.is_empty() {
            base = safe_track_stem(video_id).unwrap_or_else(|| "Tay Music Track".to_string());
        }

        let current_owned = index.get(video_id).map(|e| e.file_name.as_str());
        let is_taken = |candidate: &str| -> bool {
            for (other_vid, entry) in index {
                if other_vid != video_id && entry.file_name.eq_ignore_ascii_case(candidate) {
                    return true;
                }
            }
            if dir.join(candidate).exists() {
                return current_owned
                    .map(|owned| !owned.eq_ignore_ascii_case(candidate))
                    .unwrap_or(true);
            }
            false
        };

        let first = format!("{base}.mp3");
        if !is_taken(&first) {
            return first;
        }
        for n in 1..10_000u32 {
            let candidate = format!("{base} ({n}).mp3");
            if !is_taken(&candidate) {
                return candidate;
            }
        }
        let fallback_stem = safe_track_stem(video_id).unwrap_or_else(|| "track".to_string());
        format!("{base} ({fallback_stem}).mp3")
    }

    fn resolve_entry_audio_path(dir: &Path, entry: &StoredDownloadEntry) -> Option<PathBuf> {
        let rel = dir.join(&entry.file_name);
        if rel.is_file() {
            return Some(rel);
        }
        if let Some(ref abs) = entry.file_path {
            let p = PathBuf::from(abs);
            if p.is_file() {
                return Some(p);
            }
        }
        None
    }

    fn resolve_aux_file(dir: &Path, rel: &str) -> Option<PathBuf> {
        let direct = dir.join(rel);
        if direct.is_file() {
            return Some(direct);
        }
        if !rel.starts_with(META_DIR_NAME) {
            let in_meta = dir.join(META_DIR_NAME).join(rel);
            if in_meta.is_file() {
                return Some(in_meta);
            }
        }
        None
    }

    fn load_index_from_disk(dir: &Path) -> HashMap<String, StoredDownloadEntry> {
        let meta_index = dir.join(META_DIR_NAME).join(INDEX_FILE_NAME);
        let legacy_index = dir.join(INDEX_FILE_NAME);
        let raw = if meta_index.is_file() {
            std::fs::read_to_string(&meta_index).ok()
        } else if legacy_index.is_file() {
            std::fs::read_to_string(&legacy_index).ok()
        } else {
            None
        };
        let Some(raw) = raw else {
            return HashMap::new();
        };
        let Ok(list) = serde_json::from_str::<Vec<StoredDownloadEntry>>(&raw) else {
            return HashMap::new();
        };
        let mut map = HashMap::new();
        for mut entry in list {
            if let Some(resolved_audio) = Self::resolve_entry_audio_path(dir, &entry) {
                entry.file_path = Some(resolved_audio.to_string_lossy().to_string());
                if let Some(ref cf) = entry.cover_file {
                    if Self::resolve_aux_file(dir, cf).is_none() {
                        entry.cover_file = None;
                    }
                }
                if let Some(ref lf) = entry.lyrics_file {
                    if Self::resolve_aux_file(dir, lf).is_none() {
                        entry.lyrics_file = None;
                    }
                }
                map.insert(entry.video_id.clone(), entry);
            }
        }
        map
    }

    pub fn write_index_to_disk(
        dir: &Path,
        entries: &HashMap<String, StoredDownloadEntry>,
    ) -> Result<(), String> {
        if !dir.exists() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let meta_dir = Self::ensure_meta_dir(dir)?;
        let mut list: Vec<&StoredDownloadEntry> = entries.values().collect();
        list.sort_by(|a, b| b.downloaded_at.cmp(&a.downloaded_at));
        let json_str = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
        let index_path = meta_dir.join(INDEX_FILE_NAME);
        let tmp_path = meta_dir.join(format!("{INDEX_FILE_NAME}.tmp"));
        std::fs::write(&tmp_path, json_str.as_bytes()).map_err(|e| e.to_string())?;
        if index_path.exists() {
            let _ = std::fs::remove_file(&index_path);
        }
        std::fs::rename(&tmp_path, &index_path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            e.to_string()
        })?;

        let legacy_index = dir.join(INDEX_FILE_NAME);
        if legacy_index.exists() {
            let _ = std::fs::remove_file(&legacy_index);
        }
        Ok(())
    }

    /// Safely move a file across same or different drives on Windows:
    /// try `std::fs::rename` first; on cross-device error, copy -> verify size -> remove source.
    pub fn safe_move_file(src: &Path, dst: &Path) -> Result<(), String> {
        if src == dst {
            return Ok(());
        }
        if let Some(parent) = dst.parent() {
            if !parent.exists() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        if std::fs::rename(src, dst).is_ok() {
            return Ok(());
        }

        let expected_size = std::fs::metadata(src)
            .map_err(|e| format!("Không thể đọc file nguồn '{}': {e}", src.display()))?
            .len();
        let copied = std::fs::copy(src, dst)
            .map_err(|e| format!("Không thể sao chép sang '{}': {e}", dst.display()))?;
        if copied != expected_size {
            let _ = std::fs::remove_file(dst);
            return Err(format!(
                "Kích thước sau khi sao chép không khớp ({copied} != {expected_size})"
            ));
        }

        std::fs::remove_file(src).map_err(|e| {
            format!(
                "Đã chép xong nhưng không thể xóa file cũ '{}': {e}",
                src.display()
            )
        })?;
        Ok(())
    }

    fn emit_progress(
        app: &AppHandle,
        video_id: &str,
        percent: u8,
        status: &str,
        message: Option<String>,
        error: Option<String>,
    ) {
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                video_id: video_id.to_string(),
                percent,
                status: status.to_string(),
                message,
                error,
            },
        );
    }

    fn create_hidden_std_command(program: &Path) -> std::process::Command {
        let mut cmd = std::process::Command::new(program);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }

    fn create_hidden_tokio_command(program: &Path) -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new(program);
        #[cfg(windows)]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }

    fn is_executable_ffmpeg(path: &Path) -> bool {
        if !path.is_file() {
            return false;
        }
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() < 1_000_000 {
                return false;
            }
        }
        Self::create_hidden_std_command(path)
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    fn find_ffmpeg_in_path() -> Option<PathBuf> {
        let path_var = std::env::var_os("PATH")?;
        #[cfg(windows)]
        let exe_names = ["ffmpeg.exe", "ffmpeg"];
        #[cfg(not(windows))]
        let exe_names = ["ffmpeg"];

        for dir in std::env::split_paths(&path_var) {
            for name in exe_names {
                let candidate = dir.join(name);
                if Self::is_executable_ffmpeg(&candidate) {
                    return Some(candidate);
                }
            }
        }
        None
    }

    async fn ensure_ffmpeg(
        &self,
        client: &Client,
        app: &AppHandle,
        video_id: &str,
        cancel_flag: &AtomicBool,
    ) -> Result<PathBuf, String> {
        if let Some(sys_ffmpeg) = Self::find_ffmpeg_in_path() {
            return Ok(sys_ffmpeg);
        }

        let bin_dir = self.app_data_dir.join("bin");
        let local_ffmpeg = bin_dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
        if Self::is_executable_ffmpeg(&local_ffmpeg) {
            return Ok(local_ffmpeg);
        }

        let _install_guard = self.ffmpeg_install_lock.lock().await;

        if Self::is_executable_ffmpeg(&local_ffmpeg) {
            return Ok(local_ffmpeg);
        }

        if !bin_dir.exists() {
            std::fs::create_dir_all(&bin_dir)
                .map_err(|e| format!("Không tạo được thư mục lưu FFmpeg: {e}"))?;
        }

        Self::emit_progress(
            app,
            video_id,
            5,
            "preparing_ffmpeg",
            Some("Đang chuẩn bị bộ chuyển đổi MP3...".to_string()),
            None,
        );

        let zip_part = bin_dir.join("ffmpeg-download.zip.part");
        let exe_part = bin_dir.join("ffmpeg.exe.part");
        let _ = tokio::fs::remove_file(&zip_part).await;
        let _ = tokio::fs::remove_file(&exe_part).await;

        let mut downloaded_ok = false;
        let mut last_err = String::new();

        for zip_url in FFMPEG_DOWNLOAD_URLS {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = tokio::fs::remove_file(&zip_part).await;
                return Err("__CANCELLED__".to_string());
            }

            let resp = match client
                .get(zip_url)
                .header(header::USER_AGENT, USER_AGENT_WEB)
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = format!("HTTP {}", r.status());
                    continue;
                }
                Err(e) => {
                    last_err = e.to_string();
                    continue;
                }
            };

            let total_len = resp.content_length().unwrap_or(0);
            let mut file = match tokio::fs::File::create(&zip_part).await {
                Ok(f) => f,
                Err(e) => {
                    last_err = e.to_string();
                    continue;
                }
            };

            let mut stream = resp.bytes_stream();
            let mut written: u64 = 0;
            let mut last_pct: u8 = 5;
            let mut stream_err: Option<String> = None;

            while let Some(chunk_res) = stream.next().await {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(file);
                    let _ = tokio::fs::remove_file(&zip_part).await;
                    return Err("__CANCELLED__".to_string());
                }
                match chunk_res {
                    Ok(chunk) => {
                        if let Err(e) = file.write_all(&chunk).await {
                            stream_err = Some(e.to_string());
                            break;
                        }
                        written += chunk.len() as u64;
                        if total_len > 0 {
                            let pct = (5 + (written.saturating_mul(20) / total_len)).min(25) as u8;
                            if pct >= last_pct + 2 {
                                last_pct = pct;
                                let dl_pct = ((written.saturating_mul(100)) / total_len).min(100);
                                Self::emit_progress(
                                    app,
                                    video_id,
                                    pct,
                                    "preparing_ffmpeg",
                                    Some(format!("Đang chuẩn bị bộ chuyển đổi MP3... ({dl_pct}%)")),
                                    None,
                                );
                            }
                        }
                    }
                    Err(e) => {
                        stream_err = Some(e.to_string());
                        break;
                    }
                }
            }

            if let Some(err) = stream_err {
                last_err = err;
                let _ = tokio::fs::remove_file(&zip_part).await;
                continue;
            }
            if let Err(e) = file.flush().await {
                last_err = e.to_string();
                let _ = tokio::fs::remove_file(&zip_part).await;
                continue;
            }
            downloaded_ok = true;
            break;
        }

        if !downloaded_ok {
            let _ = tokio::fs::remove_file(&zip_part).await;
            return Err(format!(
                "Không thể tải bộ chuyển đổi MP3 (FFmpeg): {last_err}"
            ));
        }

        if cancel_flag.load(Ordering::SeqCst) {
            let _ = tokio::fs::remove_file(&zip_part).await;
            return Err("__CANCELLED__".to_string());
        }

        Self::emit_progress(
            app,
            video_id,
            26,
            "preparing_ffmpeg",
            Some("Đang giải nén bộ chuyển đổi MP3...".to_string()),
            None,
        );

        let zip_for_extract = zip_part.clone();
        let exe_part_for_extract = exe_part.clone();
        let final_for_extract = local_ffmpeg.clone();

        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let zip_file = std::fs::File::open(&zip_for_extract)
                .map_err(|e| format!("Không thể mở gói FFmpeg: {e}"))?;
            let mut archive = zip::ZipArchive::new(zip_file)
                .map_err(|e| format!("Gói FFmpeg không hợp lệ: {e}"))?;

            let mut target_idx = None;
            for i in 0..archive.len() {
                if let Ok(entry) = archive.by_index(i) {
                    if !entry.is_dir() {
                        let name = entry.name().replace('\\', "/");
                        let base = name.rsplit('/').next().unwrap_or("");
                        if base.eq_ignore_ascii_case("ffmpeg.exe") {
                            target_idx = Some(i);
                            break;
                        }
                    }
                }
            }

            let Some(idx) = target_idx else {
                return Err("Không tìm thấy ffmpeg.exe bên trong gói tải về.".to_string());
            };

            let mut entry = archive
                .by_index(idx)
                .map_err(|e| format!("Lỗi đọc ffmpeg.exe từ zip: {e}"))?;
            let mut out = std::fs::File::create(&exe_part_for_extract)
                .map_err(|e| format!("Không thể ghi ffmpeg.exe: {e}"))?;
            std::io::copy(&mut entry, &mut out)
                .map_err(|e| format!("Lỗi giải nén ffmpeg.exe: {e}"))?;
            out.sync_all().map_err(|e| e.to_string())?;
            drop(out);

            if final_for_extract.exists() {
                let _ = std::fs::remove_file(&final_for_extract);
            }
            std::fs::rename(&exe_part_for_extract, &final_for_extract)
                .map_err(|e| format!("Không thể lưu ffmpeg.exe: {e}"))?;
            let _ = std::fs::remove_file(&zip_for_extract);
            Ok(())
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ giải nén FFmpeg: {e}"))??;

        if !Self::is_executable_ffmpeg(&local_ffmpeg) {
            return Err("FFmpeg sau khi giải nén không hoạt động hợp lệ.".to_string());
        }

        Ok(local_ffmpeg)
    }

    async fn run_ffmpeg_once(
        ffmpeg_path: &Path,
        args: &[String],
        cancel_flag: &AtomicBool,
        out_path: &Path,
    ) -> Result<(), String> {
        let mut child = Self::create_hidden_tokio_command(ffmpeg_path)
            .args(args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("Không thể khởi chạy FFmpeg: {e}"))?;

        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = child.kill().await;
                let _ = child.wait().await;
                let _ = tokio::fs::remove_file(out_path).await;
                return Err("__CANCELLED__".to_string());
            }

            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() && out_path.is_file() {
                        let size = std::fs::metadata(out_path).map(|m| m.len()).unwrap_or(0);
                        if size > 1024 {
                            return Ok(());
                        }
                    }
                    let mut err_buf = String::new();
                    if let Some(mut stderr) = child.stderr.take() {
                        use tokio::io::AsyncReadExt;
                        let _ = stderr.read_to_string(&mut err_buf).await;
                    }
                    let trimmed_err = err_buf.lines().rev().take(3).collect::<Vec<_>>().join(" ");
                    let _ = tokio::fs::remove_file(out_path).await;
                    return Err(if trimmed_err.is_empty() {
                        format!("FFmpeg trả về mã lỗi {}", status)
                    } else {
                        format!("FFmpeg chuyển MP3 thất bại: {trimmed_err}")
                    });
                }
                Ok(None) => {
                    sleep(Duration::from_millis(120)).await;
                }
                Err(e) => {
                    let _ = child.kill().await;
                    let _ = tokio::fs::remove_file(out_path).await;
                    return Err(format!("Lỗi theo dõi tiến trình FFmpeg: {e}"));
                }
            }
        }
    }

    async fn convert_to_mp3(
        ffmpeg_path: &Path,
        raw_audio_path: &Path,
        cover_path: Option<&Path>,
        mp3_out_path: &Path,
        title: &str,
        artist: &str,
        cancel_flag: &AtomicBool,
    ) -> Result<(), String> {
        let raw_str = raw_audio_path.to_string_lossy().to_string();
        let out_str = mp3_out_path.to_string_lossy().to_string();
        let meta_title = format!("title={}", title.replace(['\r', '\n'], " "));
        let meta_artist = format!("artist={}", artist.replace(['\r', '\n'], " "));

        let valid_cover = cover_path.filter(|p| {
            p.is_file() && std::fs::metadata(p).map(|m| m.len() > 512).unwrap_or(false)
        });

        if let Some(cov) = valid_cover {
            let cov_str = cov.to_string_lossy().to_string();
            let args_with_art = vec![
                "-y".to_string(),
                "-hide_banner".to_string(),
                "-loglevel".to_string(),
                "error".to_string(),
                "-i".to_string(),
                raw_str.clone(),
                "-i".to_string(),
                cov_str,
                "-map".to_string(),
                "0:a:0".to_string(),
                "-map".to_string(),
                "1:v:0".to_string(),
                "-c:v".to_string(),
                "mjpeg".to_string(),
                "-disposition:v:0".to_string(),
                "attached_pic".to_string(),
                "-metadata:s:v".to_string(),
                "title=Album cover".to_string(),
                "-metadata:s:v".to_string(),
                "comment=Cover (front)".to_string(),
                "-codec:a".to_string(),
                "libmp3lame".to_string(),
                "-b:a".to_string(),
                "320k".to_string(),
                "-ar".to_string(),
                "44100".to_string(),
                "-id3v2_version".to_string(),
                "3".to_string(),
                "-write_id3v1".to_string(),
                "1".to_string(),
                "-metadata".to_string(),
                meta_title.clone(),
                "-metadata".to_string(),
                meta_artist.clone(),
                "-metadata".to_string(),
                "comment=Tày Music Offline 320kbps".to_string(),
                out_str.clone(),
            ];

            match Self::run_ffmpeg_once(ffmpeg_path, &args_with_art, cancel_flag, mp3_out_path)
                .await
            {
                Ok(()) => return Ok(()),
                Err(e) if e == "__CANCELLED__" => return Err(e),
                Err(err) => {
                    log::warn!(
                        "[Downloader] FFmpeg embed cover failed ({err}), retrying audio-only MP3 conversion..."
                    );
                }
            }
        }

        let args_audio_only = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
            "-i".to_string(),
            raw_str,
            "-vn".to_string(),
            "-codec:a".to_string(),
            "libmp3lame".to_string(),
            "-b:a".to_string(),
            "320k".to_string(),
            "-ar".to_string(),
            "44100".to_string(),
            "-id3v2_version".to_string(),
            "3".to_string(),
            "-write_id3v1".to_string(),
            "1".to_string(),
            "-metadata".to_string(),
            meta_title,
            "-metadata".to_string(),
            meta_artist,
            "-metadata".to_string(),
            "comment=Tày Music Offline 320kbps".to_string(),
            out_str,
        ];

        Self::run_ffmpeg_once(ffmpeg_path, &args_audio_only, cancel_flag, mp3_out_path).await
    }

    fn to_public_track(entry: &StoredDownloadEntry, proxy: &LocalStreamProxy) -> DownloadedTrack {
        let local_cover_url = entry
            .cover_file
            .as_ref()
            .map(|_| proxy.get_local_cover_url(&entry.video_id));
        DownloadedTrack {
            video_id: entry.video_id.clone(),
            title: entry.title.clone(),
            artist: entry.artist.clone(),
            duration: entry.duration,
            file_name: entry.file_name.clone(),
            file_path: entry.file_path.clone(),
            mime_type: entry.mime_type.clone(),
            cover_file: entry.cover_file.clone(),
            lyrics_file: entry.lyrics_file.clone(),
            file_size: entry.file_size,
            downloaded_at: entry.downloaded_at,
            local_stream_url: proxy.get_local_audio_url(&entry.video_id),
            local_cover_url,
            source_thumbnail: entry.source_thumbnail.clone(),
        }
    }

    async fn fetch_hls_to_file(
        client: &Client,
        m3u8_url: &str,
        part_path: &Path,
        cancel_flag: &AtomicBool,
        app: &AppHandle,
        video_id: &str,
    ) -> Result<u64, String> {
        let res = client
            .get(m3u8_url)
            .header(header::USER_AGENT, USER_AGENT_WEB)
            .header(header::ACCEPT, "*/*")
            .send()
            .await
            .map_err(|e| format!("Không thể tải playlist HLS: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("HLS playlist HTTP {}", res.status()));
        }
        let playlist_text = res.text().await.map_err(|e| e.to_string())?;
        let base_url = Url::parse(m3u8_url).ok();

        let mut segment_urls = Vec::new();
        for raw_line in playlist_text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if line.starts_with("http://") || line.starts_with("https://") {
                segment_urls.push(line.to_string());
            } else if let Some(ref base) = base_url {
                if let Ok(joined) = base.join(line) {
                    segment_urls.push(joined.to_string());
                }
            }
        }
        if segment_urls.is_empty() {
            return Err("Không tìm thấy phân đoạn âm thanh HLS nào".to_string());
        }

        let mut file = tokio::fs::File::create(part_path)
            .await
            .map_err(|e| format!("Không tạo được file tạm: {e}"))?;
        let total = segment_urls.len();
        let mut total_bytes = 0u64;
        let mut last_pct = 28u8;

        for (idx, seg_url) in segment_urls.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(file);
                let _ = tokio::fs::remove_file(part_path).await;
                return Err("__CANCELLED__".to_string());
            }
            let seg_res = client
                .get(seg_url)
                .header(header::USER_AGENT, USER_AGENT_WEB)
                .header(header::ACCEPT, "*/*")
                .send()
                .await
                .map_err(|e| format!("Lỗi tải segment HLS: {e}"))?;
            if !seg_res.status().is_success() {
                return Err(format!("Segment HLS HTTP {}", seg_res.status()));
            }
            let bytes = seg_res.bytes().await.map_err(|e| e.to_string())?;
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Lỗi ghi file tạm: {e}"))?;
            total_bytes += bytes.len() as u64;

            let pct = (28 + ((idx + 1) * 50 / total)).min(78) as u8;
            if pct >= last_pct + 2 || idx + 1 == total {
                last_pct = pct;
                Self::emit_progress(app, video_id, pct, "downloading", None, None);
            }
        }

        file.flush().await.map_err(|e| e.to_string())?;
        Ok(total_bytes)
    }

    async fn fetch_chunked_audio_to_file(
        client: &Client,
        playback: &PlaybackData,
        part_path: &Path,
        cancel_flag: &AtomicBool,
        app: &AppHandle,
        video_id: &str,
    ) -> Result<u64, String> {
        let mut total_length = YTPlayerUtils::parse_content_length(&playback.format).unwrap_or(0);
        if total_length == 0 {
            if let Ok(parsed) = Url::parse(&playback.original_stream_url) {
                if let Some(cl) = parsed
                    .query_pairs()
                    .find(|(k, _)| k == "clen")
                    .and_then(|(_, v)| v.parse::<u64>().ok())
                {
                    total_length = cl;
                }
            }
        }

        let build_req = |url: &str, range: Option<&str>| {
            let mut req = client.get(url);
            for (k, v) in &playback.stream_headers {
                req = req.header(k.as_str(), v.as_str());
            }
            if !playback.stream_headers.contains_key("User-Agent") {
                req = req.header(header::USER_AGENT, USER_AGENT_WEB);
            }
            req = req.header(header::ACCEPT_ENCODING, "identity");
            if let Some(r) = range {
                req = req.header(header::RANGE, r);
            }
            req
        };

        if total_length == 0 {
            let probe_url = with_rn_param(&playback.original_stream_url, 0);
            if let Ok(probe_res) = build_req(&probe_url, Some("bytes=0-1")).send().await {
                if let Some(cr) = probe_res
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                {
                    if let Some(slash) = cr.rfind('/') {
                        if let Ok(len) = cr[slash + 1..].trim().parse::<u64>() {
                            total_length = len;
                        }
                    }
                }
            }
        }

        let mut file = tokio::fs::File::create(part_path)
            .await
            .map_err(|e| format!("Không tạo được file tạm: {e}"))?;

        if total_length == 0 {
            let direct_url = with_rn_param(&playback.original_stream_url, 0);
            let mut res = build_req(&direct_url, None)
                .send()
                .await
                .map_err(|e| format!("Không thể tải luồng âm thanh: {e}"))?;
            if !res.status().is_success() {
                return Err(format!("Máy chủ âm thanh phản hồi HTTP {}", res.status()));
            }
            let mut written = 0u64;
            while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(file);
                    let _ = tokio::fs::remove_file(part_path).await;
                    return Err("__CANCELLED__".to_string());
                }
                file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                written += chunk.len() as u64;
            }
            file.flush().await.map_err(|e| e.to_string())?;
            Self::emit_progress(app, video_id, 78, "downloading", None, None);
            return Ok(written);
        }

        let mut offset = 0u64;
        let mut rn = 0u64;
        let mut last_pct = 28u8;

        while offset < total_length {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(file);
                let _ = tokio::fs::remove_file(part_path).await;
                return Err("__CANCELLED__".to_string());
            }

            let chunk_end = std::cmp::min(offset + CHUNK_SIZE - 1, total_length - 1);
            let range = format!("bytes={offset}-{chunk_end}");
            let chunk_url = with_rn_param(&playback.original_stream_url, rn);

            let mut chunk_bytes = None;
            let mut last_err = String::new();
            for attempt in 1..=3u64 {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(file);
                    let _ = tokio::fs::remove_file(part_path).await;
                    return Err("__CANCELLED__".to_string());
                }
                match build_req(&chunk_url, Some(&range)).send().await {
                    Ok(res) if res.status().is_success() || res.status().as_u16() == 206 => {
                        match res.bytes().await {
                            Ok(b) => {
                                chunk_bytes = Some(b);
                                break;
                            }
                            Err(e) => last_err = e.to_string(),
                        }
                    }
                    Ok(res) => last_err = format!("HTTP {}", res.status()),
                    Err(e) => last_err = e.to_string(),
                }
                if attempt < 3 {
                    sleep(Duration::from_millis(attempt * 350)).await;
                }
            }

            let Some(bytes) = chunk_bytes else {
                drop(file);
                let _ = tokio::fs::remove_file(part_path).await;
                return Err(format!("Tải đoạn âm thanh thất bại: {last_err}"));
            };

            if bytes.is_empty() {
                break;
            }

            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Lỗi ghi file tạm: {e}"))?;
            offset += bytes.len() as u64;
            rn += 1;

            let pct = (28 + (offset.saturating_mul(50) / total_length)).min(78) as u8;
            if pct >= last_pct + 2 || offset >= total_length {
                last_pct = pct;
                Self::emit_progress(app, video_id, pct, "downloading", None, None);
            }
        }

        file.flush().await.map_err(|e| e.to_string())?;
        Ok(offset)
    }

    async fn download_cover_image(
        client: &Client,
        meta_dir: &Path,
        stem: &str,
        vid: &str,
        thumbnail_url: Option<&str>,
    ) -> Option<String> {
        let mut urls = Vec::new();
        let is_yt_11 = vid.len() == 11
            && !soundcloud::is_soundcloud_id(vid)
            && !vid.starts_with("LP_")
            && !vid.starts_with("VL")
            && !vid.starts_with("UC");
        if is_yt_11 {
            urls.push(format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg"));
            urls.push(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"));
        }
        if let Some(u) = thumbnail_url.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if !u.contains("googleusercontent.com") && !urls.iter().any(|x| x == u) {
                urls.push(u.to_string());
            }
        }

        for url in urls {
            let Ok(res) = client
                .get(&url)
                .header(header::USER_AGENT, USER_AGENT_WEB)
                .send()
                .await
            else {
                continue;
            };
            if !res.status().is_success() {
                continue;
            }
            let Ok(bytes) = res.bytes().await else {
                continue;
            };
            if bytes.len() < 512 {
                continue;
            }
            let file_name = format!("{stem}.jpg");
            let dest = meta_dir.join(&file_name);
            if tokio::fs::write(&dest, &bytes).await.is_ok() {
                return Some(format!("{META_DIR_NAME}/{file_name}"));
            }
        }
        None
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn download_track(
        &self,
        app: &AppHandle,
        db: &MochyDatabase,
        inner_tube: Arc<InnerTube>,
        http_client: &Client,
        proxy: &LocalStreamProxy,
        video_id: String,
        title: String,
        artist: String,
        thumbnail_url: Option<String>,
        duration: Option<i64>,
        lyrics_lrc: Option<String>,
        quality: Option<String>,
    ) -> Result<Option<DownloadedTrack>, String> {
        let vid = video_id.trim().to_string();
        let Some(stem) = safe_track_stem(&vid) else {
            return Err(format!("Mã bài hát không hợp lệ: {video_id}"));
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut flags = self.cancel_flags.lock().map_err(|e| e.to_string())?;
            if flags.contains_key(&vid) {
                return Err("Bài hát này đang được tải xuống.".to_string());
            }
            flags.insert(vid.clone(), cancel_flag.clone());
        }
        let _guard = ActiveCancelGuard {
            video_id: vid.clone(),
            flags: self.cancel_flags.clone(),
        };

        Self::emit_progress(app, &vid, 0, "queued", None, None);

        let _permit = self
            .semaphore
            .acquire()
            .await
            .map_err(|e| format!("Không thể khởi tạo hàng đợi tải: {e}"))?;

        if cancel_flag.load(Ordering::SeqCst) {
            Self::emit_progress(app, &vid, 0, "cancelled", None, None);
            return Ok(None);
        }

        // Ensure FFmpeg is available before downloading audio stream
        let ffmpeg_path = match self.ensure_ffmpeg(http_client, app, &vid, &cancel_flag).await {
            Ok(p) => p,
            Err(e) if e == "__CANCELLED__" => {
                Self::emit_progress(app, &vid, 0, "cancelled", None, None);
                return Ok(None);
            }
            Err(err) => {
                Self::emit_progress(app, &vid, 0, "error", None, Some(err.clone()));
                return Err(err);
            }
        };

        Self::emit_progress(
            app,
            &vid,
            28,
            "downloading",
            Some("Đang tải luồng âm thanh...".to_string()),
            None,
        );

        let q = quality.as_deref().unwrap_or("HIGH");
        let playback = if soundcloud::is_soundcloud_id(&vid) {
            soundcloud::resolve_playback_data(http_client, &vid, proxy).await
        } else {
            YTPlayerUtils::resolve_playback_data(&inner_tube, &vid, q).await
        };

        let playback = match playback {
            Ok(pb) => pb,
            Err(err) => {
                Self::emit_progress(app, &vid, 0, "error", None, Some(err.clone()));
                return Err(err);
            }
        };

        if cancel_flag.load(Ordering::SeqCst) {
            Self::emit_progress(app, &vid, 0, "cancelled", None, None);
            return Ok(None);
        }

        let dir = self.downloads_dir.read().await.clone();
        if !dir.exists() {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        let meta_dir = Self::ensure_meta_dir(&dir)?;

        let is_hls = playback
            .format
            .get("isHls")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let raw_part_path = meta_dir.join(format!("{stem}.raw.part"));
        let mp3_tmp_path = meta_dir.join(format!("{stem}.converting.mp3"));
        let _ = tokio::fs::remove_file(&raw_part_path).await;
        let _ = tokio::fs::remove_file(&mp3_tmp_path).await;

        // Check passed/cached lyrics upfront and spawn online lyrics fetch in parallel with audio download
        let mut initial_lrc = lyrics_lrc.filter(|s| !s.trim().is_empty());
        if initial_lrc.is_none() {
            if let Ok(Some(cached)) = db.get_cached_lyrics(&vid) {
                if !cached.lyrics.trim().is_empty() {
                    initial_lrc = Some(cached.lyrics);
                }
            }
        }
        let lyrics_task: Option<tokio::task::JoinHandle<Option<LyricsResult>>> =
            if initial_lrc.is_none() {
                let lrc_client = http_client.clone();
                let lrc_inner = Arc::clone(&inner_tube);
                let lrc_title = title.clone();
                let lrc_artist = artist.clone();
                let lrc_vid = vid.clone();
                let lrc_dur = duration.map(|d| d as f64);
                Some(tokio::spawn(async move {
                    LyricsHelper::get_lyrics(
                        &lrc_client,
                        Some(&lrc_inner),
                        &lrc_title,
                        &lrc_artist,
                        lrc_dur,
                        Some(&lrc_vid),
                    )
                    .await
                }))
            } else {
                None
            };

        let dl_res = if is_hls {
            Self::fetch_hls_to_file(
                http_client,
                &playback.original_stream_url,
                &raw_part_path,
                &cancel_flag,
                app,
                &vid,
            )
            .await
        } else {
            Self::fetch_chunked_audio_to_file(
                http_client,
                &playback,
                &raw_part_path,
                &cancel_flag,
                app,
                &vid,
            )
            .await
        };

        if let Err(err) = dl_res {
            if let Some(handle) = lyrics_task {
                handle.abort();
            }
            let _ = tokio::fs::remove_file(&raw_part_path).await;
            if err == "__CANCELLED__" {
                Self::emit_progress(app, &vid, 0, "cancelled", None, None);
                return Ok(None);
            }
            Self::emit_progress(app, &vid, 0, "error", None, Some(err.clone()));
            return Err(err);
        }

        Self::emit_progress(
            app,
            &vid,
            80,
            "downloading",
            Some("Đang tải ảnh bìa & lời bài hát...".to_string()),
            None,
        );

        // Await cover artwork (stored in .meta/) and parallel lyrics fetch concurrently
        let (cover_file, fetched_lyrics_opt) = tokio::join!(
            Self::download_cover_image(
                http_client,
                &meta_dir,
                &stem,
                &vid,
                thumbnail_url.as_deref(),
            ),
            async {
                if let Some(handle) = lyrics_task {
                    handle.await.ok().flatten()
                } else {
                    None
                }
            }
        );

        let cover_abs_path = cover_file
            .as_ref()
            .map(|cf| dir.join(cf));

        Self::emit_progress(
            app,
            &vid,
            84,
            "converting",
            Some("Đang chuyển đổi MP3 320kbps & nhúng ảnh bìa...".to_string()),
            None,
        );

        let conv_res = Self::convert_to_mp3(
            &ffmpeg_path,
            &raw_part_path,
            cover_abs_path.as_deref(),
            &mp3_tmp_path,
            &title,
            &artist,
            &cancel_flag,
        )
        .await;

        // Always remove raw stream temp file immediately after conversion
        let _ = tokio::fs::remove_file(&raw_part_path).await;

        if let Err(err) = conv_res {
            let _ = tokio::fs::remove_file(&mp3_tmp_path).await;
            if err == "__CANCELLED__" {
                Self::emit_progress(app, &vid, 0, "cancelled", None, None);
                return Ok(None);
            }
            Self::emit_progress(app, &vid, 0, "error", None, Some(err.clone()));
            return Err(err);
        }

        let mut effective_lrc = initial_lrc;
        if effective_lrc.is_none() {
            if let Some(fetched) = fetched_lyrics_opt {
                if !fetched.lyrics.trim().is_empty() {
                    let _ = db.cache_lyrics(&vid, &fetched.lyrics, &fetched.provider);
                    effective_lrc = Some(fetched.lyrics);
                }
            }
        }

        let lyrics_file = if let Some(ref lrc_text) = effective_lrc {
            let lf_name = format!("{stem}.lrc");
            if tokio::fs::write(meta_dir.join(&lf_name), lrc_text.as_bytes())
                .await
                .is_ok()
            {
                // Remove legacy root .lrc if present
                let legacy_lrc = dir.join(&lf_name);
                if legacy_lrc.is_file() {
                    let _ = tokio::fs::remove_file(legacy_lrc).await;
                }
                Some(format!("{META_DIR_NAME}/{lf_name}"))
            } else {
                None
            }
        } else {
            None
        };

        // Remove legacy root cover if present
        for cov_ext in ["jpg", "png", "webp"] {
            let legacy_cov = dir.join(format!("{stem}.{cov_ext}"));
            if legacy_cov.is_file() {
                let _ = tokio::fs::remove_file(legacy_cov).await;
            }
        }

        Self::emit_progress(
            app,
            &vid,
            96,
            "converting",
            Some("Đang lưu file MP3 hoàn chỉnh...".to_string()),
            None,
        );

        let mp3_file_name = {
            let idx_guard = self.index.read().await;
            Self::build_unique_mp3_filename(&dir, &idx_guard, &vid, &title, &artist)
        };
        let final_mp3_path = dir.join(&mp3_file_name);

        // Clean up any older file owned by this video_id (e.g., legacy {stem}.m4a)
        let old_owned_path = {
            let idx_guard = self.index.read().await;
            idx_guard
                .get(&vid)
                .and_then(|old| Self::resolve_entry_audio_path(&dir, old))
        };
        if let Some(old_p) = old_owned_path {
            if old_p != final_mp3_path && old_p.is_file() {
                let _ = tokio::fs::remove_file(&old_p).await;
            }
        }
        for old_ext in ["m4a", "webm", "opus", "mp3", "mp4", "aac", "ogg"] {
            let legacy_p = dir.join(format!("{stem}.{old_ext}"));
            if legacy_p != final_mp3_path && legacy_p.is_file() {
                let _ = tokio::fs::remove_file(legacy_p).await;
            }
        }

        if final_mp3_path.exists() {
            let _ = tokio::fs::remove_file(&final_mp3_path).await;
        }
        Self::safe_move_file(&mp3_tmp_path, &final_mp3_path)?;

        let file_size = tokio::fs::metadata(&final_mp3_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);

        let entry = StoredDownloadEntry {
            video_id: vid.clone(),
            title: title.clone(),
            artist: artist.clone(),
            duration,
            file_name: mp3_file_name,
            file_path: Some(final_mp3_path.to_string_lossy().to_string()),
            mime_type: "audio/mpeg".to_string(),
            cover_file,
            lyrics_file,
            file_size,
            downloaded_at: now_ms(),
            source_thumbnail: thumbnail_url.clone(),
        };

        {
            let mut idx_guard = self.index.write().await;
            idx_guard.insert(vid.clone(), entry.clone());
            Self::write_index_to_disk(&dir, &idx_guard)?;
        }

        // Persist song metadata in SQLite so offline library stays complete
        let song_json = json!({
            "id": vid,
            "videoId": vid,
            "title": title,
            "artists": [{ "name": artist, "id": null }],
            "duration": duration,
            "thumbnail": thumbnail_url,
            "inLibrary": now_ms()
        });
        let _ = db.upsert_song_value(&song_json);

        Self::emit_progress(app, &vid, 100, "completed", None, None);
        Ok(Some(Self::to_public_track(&entry, proxy)))
    }

    pub async fn cancel_download(&self, app: &AppHandle, video_id: &str) -> bool {
        let vid = video_id.trim();
        let found = if let Ok(flags) = self.cancel_flags.lock() {
            if let Some(flag) = flags.get(vid) {
                flag.store(true, Ordering::SeqCst);
                true
            } else {
                false
            }
        } else {
            false
        };
        if found {
            Self::emit_progress(app, vid, 0, "cancelled", None, None);
        }
        found
    }

    pub async fn delete_downloaded_track(&self, video_id: &str) -> Result<bool, String> {
        let vid = video_id.trim();
        if let Ok(flags) = self.cancel_flags.lock() {
            if let Some(flag) = flags.get(vid) {
                flag.store(true, Ordering::SeqCst);
            }
        }

        let dir = self.downloads_dir.read().await.clone();
        let removed_entry = {
            let mut idx_guard = self.index.write().await;
            let removed = idx_guard.remove(vid);
            Self::write_index_to_disk(&dir, &idx_guard)?;
            removed
        };

        if let Some(entry) = removed_entry {
            if let Some(audio_p) = Self::resolve_entry_audio_path(&dir, &entry) {
                let _ = tokio::fs::remove_file(audio_p).await;
            }
            if let Some(ref cf) = entry.cover_file {
                if let Some(p) = Self::resolve_aux_file(&dir, cf) {
                    let _ = tokio::fs::remove_file(p).await;
                }
            }
            if let Some(ref lf) = entry.lyrics_file {
                if let Some(p) = Self::resolve_aux_file(&dir, lf) {
                    let _ = tokio::fs::remove_file(p).await;
                }
            }
            if let Some(stem) = safe_track_stem(vid) {
                for ext in ["jpg", "png", "webp", "lrc", "raw.part", "converting.mp3"] {
                    let meta_p = dir.join(META_DIR_NAME).join(format!("{stem}.{ext}"));
                    if meta_p.is_file() {
                        let _ = tokio::fs::remove_file(meta_p).await;
                    }
                }
            }
            return Ok(true);
        }

        // Also clean orphaned files matching safe stem if any
        if let Some(stem) = safe_track_stem(vid) {
            for ext in [
                "m4a", "webm", "opus", "mp3", "mp4", "aac", "ogg", "jpg", "png", "webp", "lrc",
            ] {
                let p = dir.join(format!("{stem}.{ext}"));
                if p.exists() {
                    let _ = tokio::fs::remove_file(p).await;
                }
                let meta_p = dir.join(META_DIR_NAME).join(format!("{stem}.{ext}"));
                if meta_p.exists() {
                    let _ = tokio::fs::remove_file(meta_p).await;
                }
            }
        }
        Ok(false)
    }

    pub async fn get_downloaded_tracks(&self, proxy: &LocalStreamProxy) -> Vec<DownloadedTrack> {
        let dir = self.downloads_dir.read().await.clone();
        let guard = self.index.read().await;
        let mut tracks: Vec<DownloadedTrack> = guard
            .values()
            .filter(|e| Self::resolve_entry_audio_path(&dir, e).is_some())
            .map(|e| Self::to_public_track(e, proxy))
            .collect();
        tracks.sort_by(|a, b| b.downloaded_at.cmp(&a.downloaded_at));
        tracks
    }

    pub async fn get_local_playback(
        &self,
        proxy: &LocalStreamProxy,
        video_id: &str,
    ) -> Option<PlaybackData> {
        let vid = video_id.trim();
        let dir = self.downloads_dir.read().await.clone();
        let entry = self.index.read().await.get(vid)?.clone();
        let audio_path = Self::resolve_entry_audio_path(&dir, &entry)?;
        let actual_size = std::fs::metadata(&audio_path)
            .map(|m| m.len())
            .unwrap_or(entry.file_size);

        let local_url = proxy.get_local_audio_url(vid);
        Some(PlaybackData {
            audio_config: None,
            video_details: Some(json!({
                "videoId": vid,
                "title": entry.title,
                "author": entry.artist,
                "lengthSeconds": entry.duration.unwrap_or(0).to_string(),
            })),
            playback_tracking: None,
            format: json!({
                "mimeType": entry.mime_type,
                "bitrate": if entry.mime_type == "audio/mpeg" { 320000 } else { 160000 },
                "contentLength": actual_size,
                "isLocal": true
            }),
            stream_url: local_url.clone(),
            original_stream_url: local_url,
            stream_expires_in_seconds: 86400,
            stream_client: "LOCAL".to_string(),
            stream_headers: HashMap::new(),
        })
    }

    pub async fn read_local_lyrics(&self, video_id: &str) -> Option<String> {
        let vid = video_id.trim();
        let dir = self.downloads_dir.read().await.clone();
        let rel_opt = {
            let guard = self.index.read().await;
            guard.get(vid).and_then(|e| e.lyrics_file.clone())
        };
        let mut candidates = Vec::new();
        if let Some(rel) = rel_opt {
            candidates.push(dir.join(&rel));
            if !rel.starts_with(META_DIR_NAME) {
                candidates.push(dir.join(META_DIR_NAME).join(&rel));
            }
        }
        if let Some(stem) = safe_track_stem(vid) {
            candidates.push(dir.join(META_DIR_NAME).join(format!("{stem}.lrc")));
            candidates.push(dir.join(format!("{stem}.lrc")));
        }
        for path in candidates {
            if path.is_file() {
                if let Ok(text) = tokio::fs::read_to_string(&path).await {
                    if !text.trim().is_empty() {
                        return Some(text);
                    }
                }
            }
        }
        None
    }

    pub async fn save_local_lyrics_if_downloaded(
        &self,
        video_id: &str,
        lyrics: &str,
    ) -> Result<(), String> {
        let vid = video_id.trim();
        if vid.is_empty() || lyrics.trim().is_empty() {
            return Ok(());
        }
        let dir = self.downloads_dir.read().await.clone();
        let mut idx_guard = self.index.write().await;
        let Some(entry) = idx_guard.get_mut(vid) else {
            return Ok(());
        };
        let meta_dir = Self::ensure_meta_dir(&dir)?;
        let stem = safe_track_stem(vid).ok_or_else(|| "Invalid track id".to_string())?;
        let lf_name = format!("{stem}.lrc");
        tokio::fs::write(meta_dir.join(&lf_name), lyrics.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        entry.lyrics_file = Some(format!("{META_DIR_NAME}/{lf_name}"));
        Self::write_index_to_disk(&dir, &idx_guard)?;
        Ok(())
    }

    pub async fn get_storage_info(&self) -> StorageInfo {
        let dir = self.downloads_dir.read().await.clone();
        let guard = self.index.read().await;
        let mut total_bytes = 0u64;
        let mut track_count = 0usize;

        for entry in guard.values() {
            if let Some(audio_p) = Self::resolve_entry_audio_path(&dir, entry) {
                track_count += 1;
                total_bytes += std::fs::metadata(&audio_p)
                    .map(|m| m.len())
                    .unwrap_or(entry.file_size);
                if let Some(ref cf) = entry.cover_file {
                    if let Some(p) = Self::resolve_aux_file(&dir, cf) {
                        if let Ok(m) = std::fs::metadata(p) {
                            total_bytes += m.len();
                        }
                    }
                }
                if let Some(ref lf) = entry.lyrics_file {
                    if let Some(p) = Self::resolve_aux_file(&dir, lf) {
                        if let Ok(m) = std::fs::metadata(p) {
                            total_bytes += m.len();
                        }
                    }
                }
            }
        }

        StorageInfo {
            downloads_dir: dir.to_string_lossy().to_string(),
            total_bytes,
            track_count,
        }
    }

    pub async fn change_downloads_dir(
        &self,
        db: &MochyDatabase,
        new_dir: PathBuf,
        migrate_existing: bool,
    ) -> Result<StorageInfo, String> {
        if self
            .cancel_flags
            .lock()
            .map(|f| !f.is_empty())
            .unwrap_or(false)
        {
            return Err("Vui lòng đợi hoặc hủy các bài đang tải trước khi đổi thư mục.".to_string());
        }

        let old_dir = self.downloads_dir.read().await.clone();
        if new_dir == old_dir {
            return Ok(self.get_storage_info().await);
        }
        if new_dir.starts_with(&old_dir) && old_dir != Path::new("") {
            return Err(
                "Không thể chọn thư mục con bên trong thư mục lưu nhạc hiện tại.".to_string(),
            );
        }

        if !new_dir.exists() {
            std::fs::create_dir_all(&new_dir)
                .map_err(|e| format!("Không thể tạo thư mục đích: {e}"))?;
        }

        // Verify write permission in target folder before moving files
        let probe_file = new_dir.join(".tay_music_write_test");
        std::fs::write(&probe_file, b"ok")
            .map_err(|e| format!("Không có quyền ghi vào thư mục đã chọn: {e}"))?;
        let _ = std::fs::remove_file(&probe_file);

        if migrate_existing {
            let new_meta_dir = Self::ensure_meta_dir(&new_dir)?;
            let mut updated_entries = HashMap::new();
            let old_entries: Vec<(String, StoredDownloadEntry)> = {
                let guard = self.index.read().await;
                guard.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
            };

            for (vid, mut entry) in old_entries {
                if let Some(src_audio) = Self::resolve_entry_audio_path(&old_dir, &entry) {
                    let dst_audio = new_dir.join(&entry.file_name);
                    Self::safe_move_file(&src_audio, &dst_audio)?;
                    entry.file_path = Some(dst_audio.to_string_lossy().to_string());
                }

                if let Some(ref cf) = entry.cover_file.clone() {
                    if let Some(src_cover) = Self::resolve_aux_file(&old_dir, cf) {
                        let base_name = src_cover
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| format!("{vid}.jpg"));
                        let dst_cover = new_meta_dir.join(&base_name);
                        Self::safe_move_file(&src_cover, &dst_cover)?;
                        entry.cover_file = Some(format!("{META_DIR_NAME}/{base_name}"));
                    }
                }

                if let Some(ref lf) = entry.lyrics_file.clone() {
                    if let Some(src_lrc) = Self::resolve_aux_file(&old_dir, lf) {
                        let base_name = src_lrc
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| format!("{vid}.lrc"));
                        let dst_lrc = new_meta_dir.join(&base_name);
                        Self::safe_move_file(&src_lrc, &dst_lrc)?;
                        entry.lyrics_file = Some(format!("{META_DIR_NAME}/{base_name}"));
                    }
                }

                updated_entries.insert(vid, entry);
            }

            // Move any remaining auxiliary files inside old .meta/ directory
            let old_meta_dir = old_dir.join(META_DIR_NAME);
            if old_meta_dir.is_dir() {
                if let Ok(read_dir) = std::fs::read_dir(&old_meta_dir) {
                    for item in read_dir.flatten() {
                        let src_p = item.path();
                        if src_p.is_file() {
                            if let Some(fname) = src_p.file_name().and_then(|n| n.to_str()) {
                                if fname == INDEX_FILE_NAME
                                    || fname.ends_with(".tmp")
                                    || fname.ends_with(".part")
                                {
                                    continue;
                                }
                                let dst_p = new_meta_dir.join(fname);
                                if !dst_p.exists() {
                                    let _ = Self::safe_move_file(&src_p, &dst_p);
                                }
                            }
                        }
                    }
                }
            }

            {
                let mut idx_guard = self.index.write().await;
                *idx_guard = updated_entries;
                Self::write_index_to_disk(&new_dir, &idx_guard)?;
            }

            for old_idx in [
                old_dir.join(META_DIR_NAME).join(INDEX_FILE_NAME),
                old_dir.join(INDEX_FILE_NAME),
            ] {
                if old_idx.exists() {
                    let _ = std::fs::remove_file(old_idx);
                }
            }
            if old_meta_dir.is_dir() {
                let _ = std::fs::remove_dir(&old_meta_dir);
            }
        } else {
            let loaded = Self::load_index_from_disk(&new_dir);
            *self.index.write().await = loaded;
        }

        *self.downloads_dir.write().await = new_dir.clone();
        db.set_setting("downloads_dir", &new_dir.to_string_lossy())?;

        Ok(self.get_storage_info().await)
    }

    pub async fn resolve_audio_path_for_id(&self, video_id: &str) -> Option<PathBuf> {
        let vid = video_id.trim();
        if vid.is_empty() {
            return None;
        }
        let dir = self.downloads_dir.read().await.clone();
        let idx = self.index.read().await;
        let entry = idx.get(vid)?;
        Self::resolve_entry_audio_path(&dir, entry)
    }

    pub fn find_installed_ffmpeg(&self) -> Option<PathBuf> {
        if let Some(sys) = Self::find_ffmpeg_in_path() {
            return Some(sys);
        }
        let local_ffmpeg = self
            .app_data_dir
            .join("bin")
            .join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
        if Self::is_executable_ffmpeg(&local_ffmpeg) {
            return Some(local_ffmpeg);
        }
        None
    }

    pub async fn ensure_ffmpeg_binary(
        &self,
        client: &Client,
        app: &AppHandle,
    ) -> Result<PathBuf, String> {
        if let Some(existing) = self.find_installed_ffmpeg() {
            return Ok(existing);
        }
        let dummy_cancel = AtomicBool::new(false);
        self.ensure_ffmpeg(client, app, "__analyzer__", &dummy_cancel)
            .await
    }
}
