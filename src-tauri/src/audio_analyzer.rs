use std::f64::consts::PI;
use std::path::Path;
use std::process::Command;

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use lofty::file::FileType;
use lofty::prelude::{Accessor, AudioFile, TaggedFileExt};
use lofty::probe::Probe;

use crate::models::AudioFileAnalysis;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const SPEC_COLS: usize = 160;
pub const SPEC_ROWS: usize = 96;
const FFT_SIZE: usize = 2048;
const DB_FLOOR: f64 = -110.0;

fn create_hidden_command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[derive(Debug, Clone)]
pub struct ExtractedMetadata {
    pub codec: String,
    pub bitrate_kbps: u32,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub bit_depth: Option<u8>,
    pub duration_sec: f64,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PcmSpectrumReport {
    pub cutoff_hz: u32,
    pub spectrogram_cols: u16,
    pub spectrogram_rows: u16,
    pub spectrogram_b64: String,
}

fn format_file_type(ft: FileType, path: &Path) -> String {
    match ft {
        FileType::Flac => "FLAC".to_string(),
        FileType::Mpeg => "MP3".to_string(),
        FileType::Mp4 => "AAC / M4A".to_string(),
        FileType::Opus => "Opus".to_string(),
        FileType::Vorbis => "Ogg Vorbis".to_string(),
        FileType::Wav => "WAV".to_string(),
        FileType::Aiff => "AIFF".to_string(),
        FileType::Ape => "APE".to_string(),
        FileType::WavPack => "WavPack".to_string(),
        _ => path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_uppercase())
            .unwrap_or_else(|| "AUDIO".to_string()),
    }
}

fn read_lofty_metadata(path: &Path) -> Option<ExtractedMetadata> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    let props = tagged.properties();
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    let codec = format_file_type(tagged.file_type(), path);
    let sample_rate_hz = props.sample_rate().unwrap_or(0);
    let channels = props.channels().unwrap_or(2) as u16;
    let bit_depth = props.bit_depth();
    let duration_sec = props.duration().as_secs_f64();
    let bitrate_kbps = props
        .audio_bitrate()
        .or_else(|| props.overall_bitrate())
        .unwrap_or(0);

    let title = tag.and_then(|t| t.title()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let artist = tag.and_then(|t| t.artist()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let album = tag.and_then(|t| t.album()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    Some(ExtractedMetadata {
        codec,
        bitrate_kbps,
        sample_rate_hz,
        channels,
        bit_depth,
        duration_sec,
        title,
        artist,
        album,
    })
}

fn parse_ffmpeg_duration_secs(line: &str) -> Option<f64> {
    let idx = line.find("Duration:")?;
    let rest = line[idx + "Duration:".len()..].trim();
    let time_part = rest.split(',').next()?.trim();
    let mut parts = time_part.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn probe_with_ffmpeg(ffmpeg_path: &Path, audio_path: &Path) -> Option<ExtractedMetadata> {
    let output = create_hidden_command(ffmpeg_path)
        .arg("-hide_banner")
        .arg("-nostdin")
        .arg("-i")
        .arg(audio_path)
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&output.stderr);

    let mut codec = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_uppercase())
        .unwrap_or_else(|| "AUDIO".to_string());
    let mut bitrate_kbps: u32 = 0;
    let mut sample_rate_hz: u32 = 0;
    let mut channels: u16 = 2;
    let mut duration_sec: f64 = 0.0;

    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Duration:") {
            if let Some(d) = parse_ffmpeg_duration_secs(trimmed) {
                duration_sec = d;
            }
            if let Some(br_idx) = trimmed.find("bitrate:") {
                let after = trimmed[br_idx + "bitrate:".len()..].trim();
                if let Some(num_str) = after.split_whitespace().next() {
                    if let Ok(kb) = num_str.parse::<u32>() {
                        bitrate_kbps = kb;
                    }
                }
            }
        }
        if trimmed.contains("Audio:") {
            if let Some(a_idx) = trimmed.find("Audio:") {
                let after = &trimmed[a_idx + "Audio:".len()..];
                let tokens: Vec<&str> = after.split(',').map(|s| s.trim()).collect();
                if let Some(first) = tokens.first() {
                    let c = first.split_whitespace().next().unwrap_or("");
                    if !c.is_empty() {
                        codec = c.to_uppercase();
                    }
                }
                for tok in &tokens {
                    if tok.ends_with("Hz") {
                        if let Some(num) = tok.split_whitespace().next() {
                            if let Ok(sr) = num.parse::<u32>() {
                                sample_rate_hz = sr;
                            }
                        }
                    } else if tok.contains("mono") {
                        channels = 1;
                    } else if tok.contains("stereo") {
                        channels = 2;
                    } else if tok.ends_with("kb/s") {
                        if let Some(num) = tok.split_whitespace().next() {
                            if let Ok(kb) = num.parse::<u32>() {
                                bitrate_kbps = kb;
                            }
                        }
                    }
                }
            }
        }
    }

    if sample_rate_hz == 0 && duration_sec <= 0.0 {
        return None;
    }

    Some(ExtractedMetadata {
        codec,
        bitrate_kbps,
        sample_rate_hz,
        channels,
        bit_depth: None,
        duration_sec,
        title: None,
        artist: None,
        album: None,
    })
}

fn decode_mono_pcm_f32(
    ffmpeg_path: &Path,
    audio_path: &Path,
    target_sample_rate: Option<u32>,
) -> Result<(Vec<f32>, u32), String> {
    let mut cmd = create_hidden_command(ffmpeg_path);
    cmd.arg("-v")
        .arg("error")
        .arg("-nostdin")
        .arg("-i")
        .arg(audio_path)
        .arg("-vn")
        .arg("-t")
        .arg("300") // Analyze up to first 5 minutes for bounded memory & speed
        .arg("-ac")
        .arg("1");

    if let Some(sr) = target_sample_rate.filter(|&r| r >= 8000 && r <= 96000) {
        cmd.arg("-ar").arg(sr.to_string());
    }

    cmd.arg("-f").arg("f32le").arg("pipe:1");

    let output = cmd
        .output()
        .map_err(|e| format!("Không thể chạy FFmpeg để giải mã audio: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg giải mã thất bại: {}", err.trim()));
    }

    let raw = output.stdout;
    if raw.len() < 4 {
        return Err("File âm thanh không chứa dữ liệu PCM hợp lệ.".to_string());
    }

    let count = raw.len() / 4;
    let mut samples = Vec::with_capacity(count);
    for chunk in raw.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }

    let sr = target_sample_rate.filter(|&r| r > 0).unwrap_or(44100);
    Ok((samples, sr))
}

/// Iterative in-place Radix-2 Cooley-Tukey FFT on power-of-two real+imag arrays.
fn fft_in_place(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);

    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let angle_step = -2.0 * PI / (len as f64);
        let wlen_re = angle_step.cos();
        let wlen_im = angle_step.sin();

        let mut i = 0usize;
        while i < n {
            let mut w_re = 1.0f64;
            let mut w_im = 0.0f64;
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let t_re = re[i + k + half] * w_re - im[i + k + half] * w_im;
                let t_im = re[i + k + half] * w_im + im[i + k + half] * w_re;

                re[i + k] = u_re + t_re;
                im[i + k] = u_im + t_im;
                re[i + k + half] = u_re - t_re;
                im[i + k + half] = u_im - t_im;

                let next_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

pub fn estimate_cutoff_hz(avg_bin_db: &[f64], sample_rate_hz: u32) -> u32 {
    if avg_bin_db.is_empty() || sample_rate_hz == 0 {
        return 0;
    }
    let half_bins = avg_bin_db.len();
    let nyquist = sample_rate_hz as f64 * 0.5;
    let bin_hz = nyquist / half_bins as f64;

    // Reference midrange RMS power across 1 kHz .. 6 kHz (linear power avoids undercounting tonal harmonics)
    let ref_lo = ((1000.0 / bin_hz).floor() as usize).min(half_bins - 1);
    let ref_hi = ((6000.0 / bin_hz).ceil() as usize).clamp(ref_lo + 1, half_bins);
    let ref_lin_sum: f64 = avg_bin_db[ref_lo..ref_hi]
        .iter()
        .map(|&db| 10f64.powf(db / 10.0))
        .sum();
    let ref_db = 10.0 * (ref_lin_sum / (ref_hi - ref_lo) as f64).max(1e-12).log10();

    if ref_db <= -68.0 {
        return 0;
    }

    // Active threshold relative to signal midrange and quantization noise floor
    let threshold_db = (ref_db - 46.0).max(-82.0);
    let min_scan_bin = ((3500.0 / bin_hz).floor() as usize).min(half_bins - 1);

    for k in (min_scan_bin..half_bins).rev() {
        let prev = k.saturating_sub(1);
        let next = (k + 1).min(half_bins - 1);
        let neighbor_max = avg_bin_db[prev].max(avg_bin_db[next]);
        if avg_bin_db[k] >= threshold_db && neighbor_max >= threshold_db {
            return (k as f64 * bin_hz).round() as u32;
        }
    }

    (min_scan_bin as f64 * bin_hz).round() as u32
}

pub fn analyze_pcm_samples(samples: &[f32], sample_rate_hz: u32) -> PcmSpectrumReport {
    let half_bins = FFT_SIZE / 2;
    let mut hann = vec![0.0f64; FFT_SIZE];
    let mut win_sum = 0.0f64;
    for (i, w) in hann.iter_mut().enumerate() {
        let val = 0.5 * (1.0 - (2.0 * PI * i as f64 / (FFT_SIZE - 1) as f64).cos());
        *w = val;
        win_sum += val;
    }

    let mut spec_bytes = vec![0u8; SPEC_COLS * SPEC_ROWS];
    let mut active_bin_accum = vec![0.0f64; half_bins];
    let mut active_frames = 0usize;

    let max_start = samples.len().saturating_sub(FFT_SIZE);
    let mut re = vec![0.0f64; FFT_SIZE];
    let mut im = vec![0.0f64; FFT_SIZE];

    for col in 0..SPEC_COLS {
        let start = if SPEC_COLS > 1 && max_start > 0 {
            (col * max_start) / (SPEC_COLS - 1)
        } else {
            0
        };

        let mut frame_rms_sq = 0.0f64;
        for i in 0..FFT_SIZE {
            let s = samples.get(start + i).copied().unwrap_or(0.0) as f64;
            frame_rms_sq += s * s;
            re[i] = s * hann[i];
            im[i] = 0.0;
        }
        let frame_rms_db = 10.0 * ((frame_rms_sq / FFT_SIZE as f64).max(1e-12)).log10();

        fft_in_place(&mut re, &mut im);

        let mut frame_bins_db = vec![DB_FLOOR; half_bins];
        for k in 0..half_bins {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt();
            let scale = if k == 0 { 1.0 } else { 2.0 };
            let db = 20.0 * ((scale * mag / win_sum).max(1e-10)).log10();
            let clamped = db.clamp(DB_FLOOR, 0.0);
            frame_bins_db[k] = clamped;
        }

        if frame_rms_db > -52.0 {
            for k in 0..half_bins {
                active_bin_accum[k] += frame_bins_db[k];
            }
            active_frames += 1;
        }

        // Map bins linearly to SPEC_ROWS (row 0 = DC / bottom, row SPEC_ROWS-1 = Nyquist / top)
        for row in 0..SPEC_ROWS {
            let b0 = (row * half_bins) / SPEC_ROWS;
            let b1 = (((row + 1) * half_bins) / SPEC_ROWS).clamp(b0 + 1, half_bins);
            let mut max_db = DB_FLOOR;
            for b in b0..b1 {
                if frame_bins_db[b] > max_db {
                    max_db = frame_bins_db[b];
                }
            }
            let norm = ((max_db - DB_FLOOR) / -DB_FLOOR).clamp(0.0, 1.0);
            spec_bytes[row * SPEC_COLS + col] = (norm * 255.0).round() as u8;
        }
    }

    let avg_bin_db = if active_frames > 0 {
        active_bin_accum
            .into_iter()
            .map(|sum| sum / active_frames as f64)
            .collect::<Vec<_>>()
    } else {
        vec![DB_FLOOR; half_bins]
    };

    let cutoff_hz = estimate_cutoff_hz(&avg_bin_db, sample_rate_hz);
    let spectrogram_b64 = BASE64_STANDARD.encode(&spec_bytes);

    PcmSpectrumReport {
        cutoff_hz,
        spectrogram_cols: SPEC_COLS as u16,
        spectrogram_rows: SPEC_ROWS as u16,
        spectrogram_b64,
    }
}

pub fn classify_authenticity(
    codec: &str,
    bitrate_kbps: u32,
    sample_rate_hz: u32,
    cutoff_hz: u32,
) -> (String, String) {
    if cutoff_hz == 0 {
        return (
            "borderline".to_string(),
            "Tín hiệu quá nhỏ hoặc im lặng để xác định chính xác ngưỡng cắt tần số.".to_string(),
        );
    }

    let upper_codec = codec.to_uppercase();
    let is_lossless = ["FLAC", "WAV", "ALAC", "PCM", "AIFF", "APE", "WAVPACK", "WV"]
        .iter()
        .any(|k| upper_codec.contains(k))
        || bitrate_kbps >= 850;

    if is_lossless {
        if cutoff_hz >= 19_000 {
            return (
                "authentic".to_string(),
                format!(
                    "Phổ tần mở rộng tới {cutoff_hz} Hz ({upper_codec}) — Đạt chuẩn Lossless thật, không bị cắt dải cao."
                ),
            );
        }
        if cutoff_hz >= 17_200 {
            return (
                "borderline".to_string(),
                format!(
                    "Ngưỡng cắt ~{cutoff_hz} Hz ({upper_codec}) — Bản thu gốc giới hạn dải cao hoặc từ nguồn chất lượng cao."
                ),
            );
        }
        return (
            "upscaled".to_string(),
            format!(
                "Phát hiện cắt phổ cứng tại ~{cutoff_hz} Hz dù định dạng là {upper_codec} ({sample_rate_hz} Hz) — Dấu hiệu file bị upscale từ MP3/AAC."
            ),
        );
    }

    // Lossy codecs (MP3, AAC, Opus, Vorbis...)
    if bitrate_kbps >= 290 {
        if cutoff_hz >= 18_500 {
            return (
                "authentic".to_string(),
                format!(
                    "Ngưỡng cắt ~{cutoff_hz} Hz hoàn toàn khớp với chuẩn {upper_codec} {bitrate_kbps} kbps."
                ),
            );
        }
        if cutoff_hz >= 16_500 {
            return (
                "borderline".to_string(),
                format!(
                    "Phổ tần đạt ~{cutoff_hz} Hz (hơi thấp hơn ngưỡng 19–20 kHz của {upper_codec} 320 kbps)."
                ),
            );
        }
        return (
            "upscaled".to_string(),
            format!(
                "Băng thông chỉ đạt ~{cutoff_hz} Hz dù thông số báo {bitrate_kbps} kbps — Có thể đã re-encode từ file 128 kbps."
            ),
        );
    }

    if cutoff_hz >= 16_000 {
        (
            "authentic".to_string(),
            format!(
                "Phổ tần đạt ~{cutoff_hz} Hz, phù hợp với stream {upper_codec} ({bitrate_kbps} kbps)."
            ),
        )
    } else {
        (
            "borderline".to_string(),
            format!(
                "Ngưỡng cắt ~{cutoff_hz} Hz ({upper_codec} {bitrate_kbps} kbps) — Băng thông hạn chế ở dải siêu cao."
            ),
        )
    }
}

pub fn analyze_audio_file(audio_path: &Path, ffmpeg_path: &Path) -> Result<AudioFileAnalysis, String> {
    if !audio_path.is_file() {
        return Err(format!("Không tìm thấy file: {}", audio_path.display()));
    }

    let file_size_bytes = std::fs::metadata(audio_path).map(|m| m.len()).unwrap_or(0);
    let file_name = audio_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "audio".to_string());

    let lofty_meta = read_lofty_metadata(audio_path);
    let ffmpeg_meta = if lofty_meta.is_none()
        || lofty_meta.as_ref().map(|m| m.sample_rate_hz == 0).unwrap_or(false)
    {
        probe_with_ffmpeg(ffmpeg_path, audio_path)
    } else {
        None
    };

    let meta = match (lofty_meta, ffmpeg_meta) {
        (Some(mut l), Some(f)) => {
            if l.sample_rate_hz == 0 {
                l.sample_rate_hz = f.sample_rate_hz;
            }
            if l.bitrate_kbps == 0 {
                l.bitrate_kbps = f.bitrate_kbps;
            }
            if l.duration_sec <= 0.0 {
                l.duration_sec = f.duration_sec;
            }
            l
        }
        (Some(l), None) => l,
        (None, Some(f)) => f,
        (None, None) => ExtractedMetadata {
            codec: audio_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_uppercase())
                .unwrap_or_else(|| "AUDIO".to_string()),
            bitrate_kbps: 0,
            sample_rate_hz: 44100,
            channels: 2,
            bit_depth: None,
            duration_sec: 0.0,
            title: None,
            artist: None,
            album: None,
        },
    };

    let target_sr = if meta.sample_rate_hz > 0 {
        meta.sample_rate_hz
    } else {
        44100
    };
    let (pcm, actual_sr) = decode_mono_pcm_f32(ffmpeg_path, audio_path, Some(target_sr))?;

    let duration_sec = if meta.duration_sec > 0.0 {
        meta.duration_sec
    } else {
        pcm.len() as f64 / actual_sr.max(1) as f64
    };

    let bitrate_kbps = if meta.bitrate_kbps > 0 {
        meta.bitrate_kbps
    } else if duration_sec > 0.5 && file_size_bytes > 0 {
        (((file_size_bytes as f64) * 8.0) / duration_sec / 1000.0).round() as u32
    } else {
        0
    };

    let report = analyze_pcm_samples(&pcm, actual_sr);
    let (verdict, verdict_detail) =
        classify_authenticity(&meta.codec, bitrate_kbps, actual_sr, report.cutoff_hz);

    Ok(AudioFileAnalysis {
        file_path: audio_path.to_string_lossy().to_string(),
        file_name,
        codec: meta.codec,
        bitrate_kbps,
        sample_rate_hz: actual_sr,
        channels: meta.channels,
        bit_depth: meta.bit_depth,
        duration_sec,
        file_size_bytes,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        cutoff_hz: report.cutoff_hz,
        verdict,
        verdict_detail,
        spectrogram_cols: report.spectrogram_cols,
        spectrogram_rows: report.spectrogram_rows,
        spectrogram_b64: report.spectrogram_b64,
    })
}
