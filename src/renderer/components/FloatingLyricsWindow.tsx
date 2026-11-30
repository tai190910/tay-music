// src/renderer/components/FloatingLyricsWindow.tsx

import React, { useEffect, useState } from "react";
import { GripHorizontal, Lock, Pause, Play, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { FloatingLyricsPayload, FloatingLyricsWindowState } from "../types.ts";
import { getLyricsFontFamilyCss } from "../utils/lyricsTypography.ts";

const DEFAULT_PAYLOAD: FloatingLyricsPayload = {
  currentLine: "Tày Music",
  nextLine: "Đang chờ lời bài hát...",
  songTitle: "",
  songArtist: "",
  isPlaying: false,
  hasSong: false,
  fontFamily: "sans",
  fontSize: 22,
  inactiveOpacity: 0.55,
  activeGlow: true,
  accentHex: "#fa233b",
};

export const FloatingLyricsWindow: React.FC = () => {
  const [payload, setPayload] = useState<FloatingLyricsPayload>(DEFAULT_PAYLOAD);
  const [winState, setWinState] = useState<FloatingLyricsWindowState>({
    visible: true,
    locked: false,
  });

  useEffect(() => {
    document.documentElement.classList.add("floating-transparent");
    const api = window.mochyApi;

    api?.getFloatingLyricsSnapshot?.().then((snap) => {
      if (snap) setPayload(snap);
    });
    api?.getFloatingLyricsState?.().then((st) => {
      if (st) setWinState(st);
    });

    let unlistenState: (() => void) | null = null;
    let unlistenWin: (() => void) | null = null;
    let disposed = false;

    listen<FloatingLyricsPayload>("floating-lyrics:state", (ev) => {
      if (ev.payload) setPayload(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenState = fn;
    });

    listen<FloatingLyricsWindowState>("floating-lyrics:windowState", (ev) => {
      if (ev.payload) setWinState(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenWin = fn;
    });

    return () => {
      disposed = true;
      unlistenState?.();
      unlistenWin?.();
    };
  }, []);

  const handleDragMouseDown = () => {
    if (winState.locked) return;
    try {
      void getCurrentWindow().startDragging();
    } catch {}
  };

  const fontFamilyCss = getLyricsFontFamilyCss(payload.fontFamily);
  const activePx = Math.max(18, Math.min(34, Math.round(payload.fontSize * 1.15)));
  const nextPx = Math.max(13, Math.round(activePx * 0.68));
  const glowColor = payload.accentHex || "#fa233b";
  const activeShadow = payload.activeGlow
    ? `0 2px 10px rgba(0,0,0,0.95), 0 0 3px rgba(0,0,0,0.98), 0 0 18px ${glowColor}99`
    : "0 2px 10px rgba(0,0,0,0.96), 0 0 3px rgba(0,0,0,0.98)";

  return (
    <div
      className={`group w-screen h-screen bg-transparent flex flex-col items-center justify-center px-4 py-1.5 select-none overflow-hidden transition-colors ${
        winState.locked
          ? "pointer-events-none"
          : "hover:bg-black/25 rounded-2xl"
      }`}
    >
      {/* Thin floating glass toolbar shown on hover when unlocked */}
      {!winState.locked && (
        <div
          className="mb-1.5 px-2.5 py-1 rounded-full bg-[#101218]/85 backdrop-blur-xl border border-white/15 shadow-lg flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-150"
        >
          <button
            type="button"
            data-tauri-drag-region
            onMouseDown={handleDragMouseDown}
            title="Kéo để di chuyển vị trí"
            aria-label="Kéo để di chuyển"
            className="px-2 py-1 rounded-full text-white/75 hover:text-white hover:bg-white/10 cursor-grab active:cursor-grabbing flex items-center gap-1 text-[11px]"
          >
            <GripHorizontal className="w-3.5 h-3.5 pointer-events-none" />
          </button>

          <button
            type="button"
            onClick={() => window.mochyApi?.floatingLyricsControl?.("toggle-play")}
            title={payload.isPlaying ? "Tạm dừng" : "Phát"}
            aria-label={payload.isPlaying ? "Tạm dừng" : "Phát"}
            className="w-6 h-6 rounded-full text-white/85 hover:text-white hover:bg-white/15 flex items-center justify-center cursor-pointer"
          >
            {payload.isPlaying ? (
              <Pause className="w-3 h-3 fill-current" />
            ) : (
              <Play className="w-3 h-3 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => window.mochyApi?.setFloatingLyricsLock?.(true)}
            title="Khóa xuyên chuột (Click-through)"
            aria-label="Khóa xuyên chuột"
            className="px-2 py-0.5 rounded-full text-amber-300 hover:text-white hover:bg-amber-500/25 flex items-center gap-1 text-[11px] font-medium cursor-pointer"
          >
            <Lock className="w-3 h-3" />
            <span>Khóa</span>
          </button>

          <button
            type="button"
            onClick={() => window.mochyApi?.floatingLyricsControl?.("close")}
            title="Ẩn lời nổi"
            aria-label="Ẩn lời nổi"
            className="w-6 h-6 rounded-full text-white/75 hover:text-rose-300 hover:bg-rose-500/20 flex items-center justify-center cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* High-contrast crisp lyrics text */}
      <div
        className="w-full max-w-[660px] text-center leading-snug"
        style={{ fontFamily: fontFamilyCss }}
      >
        <div
          className="font-bold text-white truncate px-2"
          style={{
            fontSize: `${activePx}px`,
            textShadow: activeShadow,
          }}
        >
          {payload.currentLine || "Tày Music"}
        </div>

        {payload.nextLine && (
          <div
            className="font-semibold text-white truncate px-3 mt-0.5"
            style={{
              fontSize: `${nextPx}px`,
              opacity: Math.max(0.55, Math.min(0.9, payload.inactiveOpacity + 0.3)),
              textShadow: "0 1px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)",
            }}
          >
            {payload.nextLine}
          </div>
        )}
      </div>
    </div>
  );
};
