// src/renderer/components/TransitionEditorModal.tsx

import React, { useEffect, useMemo, useState } from "react";
import { X, Play, RotateCcw, Save, ArrowRight, AudioLines, Check } from "lucide-react";
import type { PlaylistTransition, Song } from "../types.ts";
import {
  TRANSITION_CURVE_OPTIONS,
  evaluateTransitionGains,
  normalizeTransitionCurve,
  type TransitionCurve,
} from "../audio/transitionCurves.ts";
import { TrackThumbnail } from "./TrackThumbnail.tsx";
import { usePlayer } from "../context/PlayerContext.tsx";

interface TransitionEditorModalProps {
  playlistId: string;
  fromSong: Song;
  toSong: Song;
  playlistSongs: Song[];
  existingTransition: PlaylistTransition | null;
  globalDuration: number;
  globalCurve: TransitionCurve;
  onSaved: (saved: PlaylistTransition) => void;
  onDeleted: (fromId: string, toId: string) => void;
  onClose: () => void;
}

export const TransitionEditorModal: React.FC<TransitionEditorModalProps> = ({
  playlistId,
  fromSong,
  toSong,
  playlistSongs,
  existingTransition,
  globalDuration,
  globalCurve,
  onSaved,
  onDeleted,
  onClose,
}) => {
  const { previewPlaylistTransition } = usePlayer();

  const fromId = ((fromSong as any).videoId || fromSong.id || "").trim();
  const toId = ((toSong as any).videoId || toSong.id || "").trim();

  const defaultOverlap = Math.max(2, Math.min(12, globalDuration || 6));
  const [fadeOutBeforeEndSec, setFadeOutBeforeEndSec] = useState<number>(
    existingTransition?.fadeOutBeforeEndSec ?? Math.max(defaultOverlap, 6)
  );
  const [entryOffsetSec, setEntryOffsetSec] = useState<number>(
    existingTransition?.entryOffsetSec ?? 0
  );
  const [overlapSec, setOverlapSec] = useState<number>(
    existingTransition?.overlapSec ?? defaultOverlap
  );
  const [curve, setCurve] = useState<TransitionCurve>(
    normalizeTransitionCurve(existingTransition?.curve ?? globalCurve)
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const svgPaths = useMemo(() => {
    const w = 420;
    const h = 128;
    const padX = 16;
    const padTop = 14;
    const padBottom = 18;
    const plotW = w - padX * 2;
    const plotH = h - padTop - padBottom;
    const steps = 40;

    const outPts: string[] = [];
    const inPts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const { outGain, inGain } = evaluateTransitionGains(curve, t);
      const x = padX + t * plotW;
      const yOut = padTop + (1 - outGain) * plotH;
      const yIn = padTop + (1 - inGain) * plotH;
      outPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yOut.toFixed(1)}`);
      inPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yIn.toFixed(1)}`);
    }

    const outLine = outPts.join(" ");
    const inLine = inPts.join(" ");
    const baseY = (padTop + plotH).toFixed(1);
    const outFill = `${outLine} L${(padX + plotW).toFixed(1)},${baseY} L${padX},${baseY} Z`;
    const inFill = `${inLine} L${(padX + plotW).toFixed(1)},${baseY} L${padX},${baseY} Z`;

    return { w, h, padX, padTop, plotW, plotH, outLine, inLine, outFill, inFill };
  }, [curve]);

  const handleSave = async () => {
    if (!window.mochyApi?.upsertPlaylistTransition || isSaving) return;
    setIsSaving(true);
    setFeedback(null);
    try {
      const saved = await window.mochyApi.upsertPlaylistTransition({
        playlistId,
        fromTrackId: fromId,
        toTrackId: toId,
        fadeOutBeforeEndSec,
        entryOffsetSec,
        overlapSec: Math.min(overlapSec, fadeOutBeforeEndSec),
        curve,
      });
      window.dispatchEvent(
        new CustomEvent("tay-transitions-changed", { detail: { playlistId } })
      );
      onSaved(saved);
      onClose();
    } catch (err: any) {
      setFeedback(typeof err === "string" ? err : err?.message || "Không thể lưu chuyển bài");
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetDefault = async () => {
    if (existingTransition && window.mochyApi?.deletePlaylistTransition) {
      await window.mochyApi.deletePlaylistTransition(playlistId, fromId, toId);
      window.dispatchEvent(
        new CustomEvent("tay-transitions-changed", { detail: { playlistId } })
      );
      onDeleted(fromId, toId);
    }
    onClose();
  };

  const handlePreview = async () => {
    if (isPreviewing) return;
    setIsPreviewing(true);
    setFeedback("Đang nạp và tua đến 5 giây trước điểm chuyển bài...");
    try {
      await previewPlaylistTransition(
        playlistId,
        fromSong,
        toSong,
        {
          playlistId,
          fromTrackId: fromId,
          toTrackId: toId,
          fadeOutBeforeEndSec,
          entryOffsetSec,
          overlapSec: Math.min(overlapSec, fadeOutBeforeEndSec),
          curve,
        },
        playlistSongs
      );
      setFeedback("Đang phát thử chuyển bài trực tiếp qua Dual Deck!");
    } catch (err: any) {
      setFeedback(typeof err === "string" ? err : err?.message || "Không thể phát thử");
    } finally {
      setIsPreviewing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Chỉnh chuyển bài tùy chỉnh"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[660px] max-h-[88vh] rounded-[24px] bg-[#15161d]/95 backdrop-blur-2xl border border-white/[0.12] shadow-[0_30px_80px_rgba(0,0,0,0.88)] overflow-hidden flex flex-col text-[#f5f5f7]"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-400/30 flex items-center justify-center text-rose-300">
              <AudioLines className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[16px] font-bold text-white">Custom Transition Editor</h2>
              <p className="text-[11.5px] text-white/55">
                Hòa trộn riêng cho cặp bài hát trong Playlist
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng chỉnh chuyển bài"
            className="w-9 h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-white/75 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Pair Banner */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-2xl bg-white/[0.04] border border-white/[0.08] p-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <TrackThumbnail
                src={fromSong.thumbnail}
                videoId={fromId}
                alt={fromSong.title}
                iconSize="sm"
                className="w-10 h-10 rounded-xl shrink-0"
              />
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300">
                  Bài ra (Track A)
                </div>
                <div className="text-[12.5px] font-semibold text-white truncate">
                  {fromSong.title}
                </div>
              </div>
            </div>

            <div className="w-7 h-7 rounded-full bg-white/[0.08] flex items-center justify-center text-white/70 shrink-0">
              <ArrowRight className="w-3.5 h-3.5" />
            </div>

            <div className="flex items-center gap-2.5 min-w-0">
              <TrackThumbnail
                src={toSong.thumbnail}
                videoId={toId}
                alt={toSong.title}
                iconSize="sm"
                className="w-10 h-10 rounded-xl shrink-0"
              />
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  Bài vào (Track B)
                </div>
                <div className="text-[12.5px] font-semibold text-white truncate">
                  {toSong.title}
                </div>
              </div>
            </div>
          </div>

          {/* Interactive SVG Crossfade Curve Visualizer */}
          <div className="rounded-2xl bg-black/35 border border-white/[0.08] p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-white/75">Biểu đồ đường cong hòa trộn</span>
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1.5 text-rose-300">
                  <span className="w-2.5 h-0.5 bg-rose-400 rounded-full" />
                  Bài A giảm âm
                </span>
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <span className="w-2.5 h-0.5 bg-emerald-400 rounded-full" />
                  Bài B vào (+{entryOffsetSec.toFixed(1)}s)
                </span>
              </div>
            </div>

            <svg
              viewBox={`0 0 ${svgPaths.w} ${svgPaths.h}`}
              className="w-full h-32 block"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="trOutGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fb7185" stopOpacity="0.26" />
                  <stop offset="100%" stopColor="#fb7185" stopOpacity="0.0" />
                </linearGradient>
                <linearGradient id="trInGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#34d399" stopOpacity="0.26" />
                  <stop offset="100%" stopColor="#34d399" stopOpacity="0.0" />
                </linearGradient>
              </defs>
              <line
                x1={svgPaths.padX}
                y1={svgPaths.padTop + svgPaths.plotH}
                x2={svgPaths.padX + svgPaths.plotW}
                y2={svgPaths.padTop + svgPaths.plotH}
                stroke="rgba(255,255,255,0.12)"
                strokeDasharray="3 3"
              />
              <line
                x1={svgPaths.padX + svgPaths.plotW / 2}
                y1={svgPaths.padTop}
                x2={svgPaths.padX + svgPaths.plotW / 2}
                y2={svgPaths.padTop + svgPaths.plotH}
                stroke="rgba(255,255,255,0.09)"
                strokeDasharray="3 3"
              />
              <path d={svgPaths.outFill} fill="url(#trOutGrad)" />
              <path d={svgPaths.inFill} fill="url(#trInGrad)" />
              <path d={svgPaths.outLine} fill="none" stroke="#fb7185" strokeWidth="2.5" strokeLinecap="round" />
              <path d={svgPaths.inLine} fill="none" stroke="#34d399" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </div>

          {/* Curve Type Selector */}
          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-white/75">Kiểu đường cong (Curve)</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TRANSITION_CURVE_OPTIONS.map((opt) => {
                const active = curve === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCurve(opt.id)}
                    title={opt.description}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? "bg-white text-[#121216] border-white font-bold"
                        : "bg-white/[0.05] hover:bg-white/[0.10] border-white/[0.08] text-white/80"
                    }`}
                  >
                    <div className="text-[12px] font-semibold">{opt.label}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Timing Sliders */}
          <div className="rounded-2xl bg-white/[0.04] border border-white/[0.08] p-4 space-y-4">
            <label className="block space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-white/80 font-medium">
                  Bắt đầu giảm âm bài A trước khi kết thúc
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.10] font-mono font-semibold tabular-nums">
                  -{fadeOutBeforeEndSec.toFixed(1)}s
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={25}
                step={0.5}
                value={fadeOutBeforeEndSec}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  setFadeOutBeforeEndSec(v);
                  if (overlapSec > v) setOverlapSec(v);
                }}
                className="w-full h-1.5 rounded-full accent-rose-400 cursor-pointer"
              />
            </label>

            <label className="block space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-white/80 font-medium">
                  Thời gian hòa trộn chồng lấn (Overlap)
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.10] font-mono font-semibold tabular-nums">
                  {Math.min(overlapSec, fadeOutBeforeEndSec).toFixed(1)}s
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={15}
                step={0.5}
                value={Math.min(overlapSec, fadeOutBeforeEndSec)}
                onChange={(e) => setOverlapSec(parseFloat(e.target.value))}
                className="w-full h-1.5 rounded-full accent-white cursor-pointer"
              />
            </label>

            <label className="block space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-white/80 font-medium">
                  Điểm vào của bài B (Entry Offset)
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white/[0.10] font-mono font-semibold tabular-nums">
                  +{entryOffsetSec.toFixed(1)}s
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={60}
                step={0.5}
                value={entryOffsetSec}
                onChange={(e) => setEntryOffsetSec(parseFloat(e.target.value))}
                className="w-full h-1.5 rounded-full accent-emerald-400 cursor-pointer"
              />
            </label>
          </div>

          {feedback && (
            <div className="px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-[12px] text-emerald-200 flex items-center gap-2">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 bg-[#121319]/80">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePreview}
              disabled={isPreviewing}
              className="min-h-[42px] px-4 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-[12.5px] font-semibold flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{isPreviewing ? "Đang chuẩn bị..." : "Nghe thử (Preview)"}</span>
            </button>

            {existingTransition && (
              <button
                type="button"
                onClick={handleResetDefault}
                className="min-h-[42px] px-3.5 rounded-full bg-white/[0.07] hover:bg-white/[0.14] border border-white/[0.10] text-white/80 text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Về mặc định</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="min-h-[42px] px-5 rounded-full bg-white hover:bg-white/90 text-[#121216] text-[12.5px] font-bold flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer shadow-lg"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? "Đang lưu..." : "Lưu chuyển bài"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
