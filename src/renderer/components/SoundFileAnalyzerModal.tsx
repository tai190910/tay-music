import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  FolderOpen,
  Activity,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Loader2,
  Disc3,
} from "lucide-react";
import { AudioFileAnalysis, Song } from "../types.ts";

interface SoundFileAnalyzerModalProps {
  isOpen: boolean;
  initialSong?: Song | null;
  initialFilePath?: string | null;
  onClose: () => void;
}

interface HoverReadout {
  x: number;
  y: number;
  timeSec: number;
  freqHz: number;
  dbFs: number;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatTimeDetailed(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00.0";
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Perceptual Inferno / Spek LUT (256 RGBA entries)
const INFERNO_LUT: Uint8ClampedArray = (() => {
  const stops: Array<[number, [number, number, number]]> = [
    [0.0, [5, 6, 14]],
    [0.2, [44, 14, 92]],
    [0.42, [136, 32, 106]],
    [0.64, [214, 75, 58]],
    [0.84, [248, 158, 34]],
    [1.0, [252, 248, 178]],
  ];
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i += 1) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k += 1) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const u = (t - s0[0]) / span;
    lut[i * 4] = Math.round(s0[1][0] + (s1[1][0] - s0[1][0]) * u);
    lut[i * 4 + 1] = Math.round(s0[1][1] + (s1[1][1] - s0[1][1]) * u);
    lut[i * 4 + 2] = Math.round(s0[1][2] + (s1[1][2] - s0[1][2]) * u);
    lut[i * 4 + 3] = 255;
  }
  return lut;
})();

export const SoundFileAnalyzerModal: React.FC<SoundFileAnalyzerModalProps> = ({
  isOpen,
  initialSong,
  initialFilePath,
  onClose,
}) => {
  const [analysis, setAnalysis] = useState<AudioFileAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverReadout | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const decodedMatrix = useMemo(() => {
    if (!analysis?.spectrogramB64) return null;
    try {
      const bin = atob(analysis.spectrogramB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes;
    } catch {
      return null;
    }
  }, [analysis]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    setHover(null);

    if (initialFilePath) {
      setLoading(true);
      setErrorMsg(null);
      window.mochyApi
        ?.analyzeTrackAudio({ filePath: initialFilePath })
        .then((res) => {
          setAnalysis(res);
        })
        .catch((err: any) => {
          setAnalysis(null);
          setErrorMsg(err?.message || String(err));
        })
        .finally(() => setLoading(false));
      return;
    }

    if (initialSong?.id) {
      setLoading(true);
      setErrorMsg(null);
      window.mochyApi
        ?.analyzeTrackAudio({ songId: initialSong.id })
        .then((res) => {
          setAnalysis(res);
        })
        .catch((err: any) => {
          setAnalysis(null);
          setErrorMsg(err?.message || String(err));
        })
        .finally(() => setLoading(false));
      return;
    }

    setErrorMsg(null);
  }, [isOpen, initialSong?.id, initialFilePath]);

  // Draw Spectrogram + Axes + Cutoff Line + Crosshair
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis || !decodedMatrix) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || 720;
    const cssH = canvas.clientHeight || 280;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const padLeft = 46;
    const padRight = 18;
    const padTop = 14;
    const padBottom = 26;
    const plotW = Math.max(100, cssW - padLeft - padRight);
    const plotH = Math.max(80, cssH - padTop - padBottom);

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#080b12";
    ctx.fillRect(0, 0, cssW, cssH);

    // Offscreen spectrogram bitmap
    const cols = Math.max(1, analysis.spectrogramCols);
    const rows = Math.max(1, analysis.spectrogramRows);
    const offscreen = document.createElement("canvas");
    offscreen.width = cols;
    offscreen.height = rows;
    const octx = offscreen.getContext("2d");
    if (octx) {
      const img = octx.createImageData(cols, rows);
      for (let r = 0; r < rows; r += 1) {
        // Flip vertically: matrix row 0 = DC (bottom), row rows-1 = Nyquist (top)
        const srcRow = rows - 1 - r;
        for (let c = 0; c < cols; c += 1) {
          const val = decodedMatrix[srcRow * cols + c] ?? 0;
          const dstIdx = (r * cols + c) * 4;
          const lutIdx = val * 4;
          img.data[dstIdx] = INFERNO_LUT[lutIdx];
          img.data[dstIdx + 1] = INFERNO_LUT[lutIdx + 1];
          img.data[dstIdx + 2] = INFERNO_LUT[lutIdx + 2];
          img.data[dstIdx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(offscreen, padLeft, padTop, plotW, plotH);
    }

    const nyquistHz = Math.max(1000, analysis.sampleRateHz * 0.5);

    // Frequency gridlines (Y-axis)
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const stepKhz = nyquistHz > 30000 ? 10 : 4;
    const maxKhz = Math.floor(nyquistHz / 1000);
    for (let khz = 0; khz <= maxKhz; khz += stepKhz) {
      const hz = khz * 1000;
      const y = padTop + (1 - hz / nyquistHz) * plotH;
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.fillStyle = "rgba(203, 213, 225, 0.78)";
      ctx.fillText(`${khz}k`, padLeft - 6, y);
    }

    // Time gridlines (X-axis)
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const dur = Math.max(1, analysis.durationSec);
    const ticks = 6;
    for (let i = 0; i <= ticks; i += 1) {
      const t = (i / ticks) * dur;
      const x = padLeft + (i / ticks) * plotW;
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();
      ctx.fillStyle = "rgba(203, 213, 225, 0.78)";
      ctx.fillText(formatDuration(t), x, padTop + plotH + 6);
    }

    // Cutoff Frequency Dashed Marker
    if (analysis.cutoffHz > 0 && analysis.cutoffHz <= nyquistHz) {
      const cutY = padTop + (1 - analysis.cutoffHz / nyquistHz) * plotH;
      ctx.save();
      ctx.strokeStyle =
        analysis.verdict === "upscaled"
          ? "rgba(251, 113, 133, 0.95)"
          : "rgba(56, 189, 248, 0.95)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, cutY);
      ctx.lineTo(padLeft + plotW, cutY);
      ctx.stroke();
      ctx.setLineDash([]);

      const badgeText = `Cutoff ${(analysis.cutoffHz / 1000).toFixed(1)} kHz`;
      const tw = ctx.measureText(badgeText).width + 12;
      const bx = padLeft + plotW - tw - 6;
      const by = Math.max(padTop + 4, cutY - 20);
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.fillRect(bx, by, tw, 17);
      ctx.fillStyle = analysis.verdict === "upscaled" ? "#fda4af" : "#7dd3fc";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, bx + 6, by + 8.5);
      ctx.restore();
    }

    // Hover Crosshair
    if (hover) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hover.x, padTop);
      ctx.lineTo(hover.x, padTop + plotH);
      ctx.moveTo(padLeft, hover.y);
      ctx.lineTo(padLeft + plotW, hover.y);
      ctx.stroke();
      ctx.restore();
    }

    // Plot Border
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(padLeft, padTop, plotW, plotH);

    ctx.restore();
  }, [analysis, decodedMatrix, hover]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis || !decodedMatrix) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const padLeft = 46;
    const padRight = 18;
    const padTop = 14;
    const padBottom = 26;
    const plotW = Math.max(100, rect.width - padLeft - padRight);
    const plotH = Math.max(80, rect.height - padTop - padBottom);

    if (x < padLeft || x > padLeft + plotW || y < padTop || y > padTop + plotH) {
      setHover(null);
      return;
    }

    const u = (x - padLeft) / plotW;
    const v = 1 - (y - padTop) / plotH;
    const nyquistHz = Math.max(1000, analysis.sampleRateHz * 0.5);

    const col = Math.min(analysis.spectrogramCols - 1, Math.max(0, Math.floor(u * analysis.spectrogramCols)));
    const row = Math.min(analysis.spectrogramRows - 1, Math.max(0, Math.floor(v * analysis.spectrogramRows)));
    const valByte = decodedMatrix[row * analysis.spectrogramCols + col] ?? 0;
    const dbFs = Math.round(((valByte / 255) * 110 - 110) * 10) / 10;

    setHover({
      x,
      y,
      timeSec: u * Math.max(0, analysis.durationSec),
      freqHz: Math.round(v * nyquistHz),
      dbFs,
    });
  };

  const handlePickLocalFile = async () => {
    if (!window.mochyApi?.pickAndAnalyzeAudioFile) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const picked = await window.mochyApi.pickAndAnalyzeAudioFile();
      if (picked) {
        setAnalysis(picked);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  const verdictStyle =
    analysis?.verdict === "authentic"
      ? {
          box: "border-emerald-400/35 bg-emerald-500/15 text-emerald-200",
          icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />,
          title: "Chất lượng xác thực (True Spectrum)",
        }
      : analysis?.verdict === "upscaled"
        ? {
            box: "border-rose-400/40 bg-rose-500/15 text-rose-200",
            icon: <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400" />,
            title: "Cảnh báo Upscale / Cắt phổ",
          }
        : {
            box: "border-amber-400/35 bg-amber-500/15 text-amber-200",
            icon: <HelpCircle className="h-5 w-5 shrink-0 text-amber-400" />,
            title: "Cận ngưỡng kiểm định",
          };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/12 bg-[#10141e]/95 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Sound File Analyzer (Spectrogram)</h2>
              <p className="text-xs text-slate-400">
                Giải mã FFmpeg + 2048-pt Hann FFT kiểm tra ngưỡng cắt phổ tần &amp; phát hiện nhạc upscale
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePickLocalFile}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/20 px-3.5 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/30 disabled:opacity-50"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Chọn file từ máy...
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
              aria-label="Đóng trình phân tích"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {loading && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] py-16 text-slate-300">
              <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
              <p className="text-sm font-medium">Đang giải mã PCM &amp; tính toán phổ tần FFT...</p>
            </div>
          )}

          {!loading && errorMsg && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/10 p-6 text-center">
              <AlertTriangle className="h-7 w-7 text-amber-400" />
              <p className="max-w-lg text-sm text-amber-100">{errorMsg}</p>
              <button
                type="button"
                onClick={handlePickLocalFile}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                <FolderOpen className="h-4 w-4" />
                Chọn một file nhạc từ ổ cứng (.mp3 / .flac / .wav)
              </button>
            </div>
          )}

          {!loading && !errorMsg && !analysis && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-white/15 bg-white/[0.02] py-16 text-center">
              <Disc3 className="h-10 w-10 text-slate-500" />
              <p className="text-sm text-slate-300">
                Chọn một bài hát đã tải Offline hoặc mở file âm thanh bất kỳ từ máy để xem Spectrogram chi tiết.
              </p>
              <button
                type="button"
                onClick={handlePickLocalFile}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                <FolderOpen className="h-4 w-4" />
                Mở file âm thanh
              </button>
            </div>
          )}

          {!loading && analysis && (
            <>
              {/* Track identity */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-white">
                    {analysis.title || analysis.fileName}
                    {analysis.artist ? ` — ${analysis.artist}` : ""}
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-400">
                    {analysis.filePath}
                  </div>
                </div>
                {analysis.album && (
                  <span className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] text-slate-300">
                    Album: {analysis.album}
                  </span>
                )}
              </div>

              {/* Verdict Banner */}
              <div className={`flex items-start gap-3 rounded-2xl border px-4 py-3.5 ${verdictStyle.box}`}>
                {verdictStyle.icon}
                <div>
                  <div className="text-sm font-semibold">{verdictStyle.title}</div>
                  <p className="mt-0.5 text-xs opacity-90">{analysis.verdictDetail}</p>
                </div>
              </div>

              {/* Spectrogram Canvas + Tooltip */}
              <div className="relative rounded-2xl border border-white/10 bg-[#080b12] p-3">
                <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                  <span>Phổ tần Spectrogram (-110 dBFS → 0 dBFS • Rê chuột để soi từng điểm)</span>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="h-2.5 w-16 rounded bg-gradient-to-r from-[#05060e] via-[#88206a] via-[#d64b3a] to-[#fcf8b2]" />
                    <span>0 dB</span>
                  </div>
                </div>

                <div className="relative">
                  <canvas
                    ref={canvasRef}
                    onMouseMove={handleCanvasMouseMove}
                    onMouseLeave={() => setHover(null)}
                    className="h-[280px] w-full cursor-crosshair rounded-xl block"
                  />
                  {hover && (
                    <div
                      className="pointer-events-none absolute z-10 rounded-lg border border-white/15 bg-slate-950/90 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 shadow-lg"
                      style={{
                        left: Math.min(hover.x + 12, 560),
                        top: Math.max(8, hover.y - 44),
                      }}
                    >
                      <div>Time: {formatTimeDetailed(hover.timeSec)}</div>
                      <div>Freq: {hover.freqHz.toLocaleString()} Hz</div>
                      <div>Level: {hover.dbFs.toFixed(1)} dBFS</div>
                    </div>
                  )}
                </div>
              </div>

              {/* 6 Technical Metric Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Codec</div>
                  <div className="mt-1 truncate text-sm font-semibold text-white">{analysis.codec}</div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Bitrate</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-sky-300">
                    {analysis.bitrateKbps > 0 ? `${analysis.bitrateKbps} kbps` : "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Sample Rate</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-white">
                    {(analysis.sampleRateHz / 1000).toFixed(1)} kHz
                    {analysis.bitDepth ? ` / ${analysis.bitDepth}b` : ""}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Ngưỡng cắt (Cutoff)</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-emerald-300">
                    {analysis.cutoffHz > 0 ? `${(analysis.cutoffHz / 1000).toFixed(1)} kHz` : "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Kênh / Thời lượng</div>
                  <div className="mt-1 text-sm font-semibold text-white">
                    {analysis.channels === 1 ? "Mono" : `${analysis.channels}ch Stereo`} •{" "}
                    {formatDuration(analysis.durationSec)}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-[11px] text-slate-400">Dung lượng</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-white">
                    {formatFileSize(analysis.fileSizeBytes)}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
