import React, { useEffect, useMemo, useState } from "react";
import {
  X,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Flame,
  Waves,
  Orbit,
  ShieldCheck,
  Activity,
  Ear,
} from "lucide-react";
import { usePlayer } from "../context/PlayerContext.tsx";
import {
  ColourMode,
  EQ_LABELS,
  EQ_PRESETS,
  REVERB_PRESETS,
  computeAutoPreampDb,
} from "../audio/audioFxEngine.ts";
import { SpectrumAnalyzerCanvas } from "./SpectrumAnalyzerCanvas.tsx";

interface AudioFxRackModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AudioFxRackModal: React.FC<AudioFxRackModalProps> = ({ isOpen, onClose }) => {
  const {
    audioFx,
    updateAudioFx,
    applyEqPreset,
    resetAudioFx,
    getSpectrumAnalyser,
    getChannelAnalysers,
    setTempAudioBypass,
    isPlaying,
    currentSong,
  } = usePlayer();

  const [isHoldingAb, setIsHoldingAb] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setIsHoldingAb(false);
      setTempAudioBypass(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      setTempAudioBypass(false);
    };
  }, [isOpen, onClose, setTempAudioBypass]);

  const autoTrimDb = useMemo(
    () =>
      (audioFx.eq.autoPreamp ?? true)
        ? computeAutoPreampDb(audioFx.eq.gains, audioFx.eq.enabled)
        : 0,
    [audioFx.eq.autoPreamp, audioFx.eq.gains, audioFx.eq.enabled],
  );

  if (!isOpen) return null;

  const effectiveBypass = audioFx.bypass || isHoldingAb;
  const manualPreampDb = audioFx.eq.preampDb ?? 0;
  const colourMode: ColourMode = audioFx.colour.mode ?? "tape";
  const colourTone = audioFx.colour.tone ?? 0;
  const colourMix = audioFx.colour.mix ?? 0.8;

  const stopHoldingAb = () => {
    if (isHoldingAb) {
      setIsHoldingAb(false);
      setTempAudioBypass(false);
    }
  };

  const handleOpenAnalyzer = () => {
    window.dispatchEvent(
      new CustomEvent("tay-open-sound-analyzer", {
        detail: { song: currentSong },
      }),
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/12 bg-[#11151f]/95 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
              <SlidersHorizontal className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Audio Lab FX Mixer</h2>
              <p className="text-xs text-slate-400">
                Engine chuẩn Mochy 8.5.2 (RBJ EQ • Analog Colour • Early-Reflection Space • 8D &amp; Crossfeed)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleOpenAnalyzer}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25"
              title="Phân tích phổ tần & phát hiện upscale cho bài hát hoặc file cục bộ"
            >
              <Activity className="h-3.5 w-3.5" />
              Phân tích file
            </button>

            <button
              type="button"
              onPointerDown={() => {
                setIsHoldingAb(true);
                setTempAudioBypass(true);
              }}
              onPointerUp={stopHoldingAb}
              onPointerLeave={stopHoldingAb}
              onPointerCancel={stopHoldingAb}
              className={`inline-flex select-none items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                isHoldingAb
                  ? "border-amber-400 bg-amber-500/25 text-amber-200 shadow-sm shadow-amber-500/20"
                  : "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
              }`}
              title="Nhấn giữ để nghe tạm âm thanh gốc chưa qua FX"
            >
              <Ear className="h-3.5 w-3.5" />
              {isHoldingAb ? "Đang nghe âm gốc (A/B)" : "Giữ để nghe âm gốc (A/B)"}
            </button>

            <button
              type="button"
              onClick={() => updateAudioFx({ bypass: !audioFx.bypass })}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                !audioFx.bypass
                  ? "border-emerald-400/40 bg-emerald-500/20 text-emerald-300"
                  : "border-rose-400/40 bg-rose-500/15 text-rose-300"
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              {audioFx.bypass ? "FX Tắt (Bypass)" : "FX Đang Bật"}
            </button>

            <button
              type="button"
              onClick={resetAudioFx}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
              title="Khôi phục mặc định"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-xl p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
              aria-label="Đóng Audio Lab"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Real-Time Spectrum + EQ Response + L/R Meters */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <div className="mb-2.5 flex items-center justify-between text-xs text-slate-400">
              <span className="font-medium text-slate-200">
                Real-Time Spectrum (20 Hz – 20 kHz, +3.5 dB/oct, Peak Hold) &amp; Đáp tuyến EQ
              </span>
              <span className="font-mono text-[11px]">
                {effectiveBypass ? "BYPASS ACTIVE" : isPlaying ? "LIVE 60FPS" : "PAUSED"}
              </span>
            </div>
            <SpectrumAnalyzerCanvas
              getSpectrumAnalyser={getSpectrumAnalyser}
              getChannelAnalysers={getChannelAnalysers}
              isPlaying={isPlaying}
              isActive={isOpen}
              eqGains={audioFx.eq.gains}
              eqEnabled={audioFx.eq.enabled}
              isBypassed={effectiveBypass}
            />
          </div>

          {/* 1. Tone / 10-Band Peaking EQ */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    updateAudioFx({
                      eq: { ...audioFx.eq, enabled: !audioFx.eq.enabled },
                    })
                  }
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    audioFx.eq.enabled
                      ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                      : "bg-white/10 text-slate-400"
                  }`}
                >
                  {audioFx.eq.enabled ? "BẬT" : "TẮT"}
                </button>
                <div>
                  <h3 className="text-sm font-semibold text-white">Tone / 10-Band Peaking EQ (Q = 1.41)</h3>
                  <p className="text-[11px] text-slate-400">
                    Auto-Preamp trim: <span className="font-mono text-emerald-300">{autoTrimDb.toFixed(1)} dB</span> •
                    Manual Preamp: <span className="font-mono text-sky-300">{manualPreampDb > 0 ? `+${manualPreampDb.toFixed(1)}` : manualPreampDb.toFixed(1)} dB</span>
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={audioFx.eq.autoPreamp ?? true}
                    onChange={(e) =>
                      updateAudioFx({
                        eq: { ...audioFx.eq, autoPreamp: e.target.checked },
                      })
                    }
                    className="accent-emerald-400"
                  />
                  Auto Headroom
                </label>

                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <span>Preamp:</span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={manualPreampDb}
                    onChange={(e) =>
                      updateAudioFx({
                        eq: { ...audioFx.eq, preampDb: Number(e.target.value) },
                      })
                    }
                    className="w-24 accent-sky-400"
                  />
                </div>
              </div>
            </div>

            {/* 12 Built-In Presets */}
            <div className="mb-4 flex flex-wrap gap-1.5">
              {EQ_PRESETS.map((preset) => {
                const active = audioFx.eq.enabled && audioFx.eq.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyEqPreset(preset.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? "bg-emerald-500 text-slate-950 shadow-sm"
                        : "bg-white/[0.06] text-slate-300 hover:bg-white/12 hover:text-white"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* 10 Vertical-Feel Band Sliders */}
            <div className="grid grid-cols-5 gap-3 sm:grid-cols-10">
              {EQ_LABELS.map((label, idx) => {
                const val = audioFx.eq.gains[idx] ?? 0;
                return (
                  <div
                    key={label}
                    className="flex flex-col items-center rounded-xl border border-white/5 bg-black/25 px-1.5 py-2.5"
                  >
                    <span className="mb-1.5 font-mono text-[11px] font-medium text-emerald-300">
                      {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                    </span>
                    <div className="flex h-28 items-center justify-center">
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={val}
                        onChange={(e) => {
                          const nextGains = [...audioFx.eq.gains];
                          nextGains[idx] = Number(e.target.value);
                          updateAudioFx({
                            eq: {
                              ...audioFx.eq,
                              enabled: true,
                              preset: "custom",
                              gains: nextGains,
                            },
                          });
                        }}
                        style={{ writingMode: "vertical-lr" as any, direction: "rtl" }}
                        className="h-24 w-4 cursor-pointer accent-emerald-400"
                      />
                    </div>
                    <span className="mt-1.5 text-[11px] font-medium text-slate-400">{label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Grid for Colour, Space/Reverb, Spatial 8D, Dynamics */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* 2. Colour / Analog Warmth */}
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Flame className="h-4 w-4 text-amber-400" />
                  <h3 className="text-sm font-semibold text-white">Colour / Saturation</h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateAudioFx({
                      colour: { ...audioFx.colour, enabled: !audioFx.colour.enabled },
                    })
                  }
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    audioFx.colour.enabled
                      ? "bg-amber-500/25 text-amber-300 ring-1 ring-amber-400/40"
                      : "bg-white/10 text-slate-400"
                  }`}
                >
                  {audioFx.colour.enabled ? "BẬT" : "TẮT"}
                </button>
              </div>

              <div className="mb-3 flex gap-1.5">
                {(["tape", "tube", "clip"] as ColourMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() =>
                      updateAudioFx({
                        colour: { ...audioFx.colour, enabled: true, mode },
                      })
                    }
                    className={`flex-1 rounded-lg py-1 text-xs font-medium capitalize transition ${
                      colourMode === mode
                        ? "bg-amber-500 text-slate-950"
                        : "bg-white/[0.06] text-slate-300 hover:bg-white/12"
                    }`}
                  >
                    {mode === "tape" ? "Tape" : mode === "tube" ? "Tube (Bias 0.3)" : "Hard Clip"}
                  </button>
                ))}
              </div>

              <div className="space-y-3 text-xs text-slate-300">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Drive Warmth</span>
                    <span className="font-mono text-amber-300">
                      {(audioFx.colour.warmth * 30).toFixed(1)} dB
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={audioFx.colour.warmth}
                    onChange={(e) =>
                      updateAudioFx({
                        colour: { ...audioFx.colour, enabled: true, warmth: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-amber-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Tilt Tone (800 Hz)</span>
                    <span className="font-mono text-amber-300">
                      {colourTone >= 0 ? `+${Math.round(colourTone * 100)}%` : `${Math.round(colourTone * 100)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={colourTone}
                    onChange={(e) =>
                      updateAudioFx({
                        colour: { ...audioFx.colour, enabled: true, tone: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-amber-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Wet / Dry Mix</span>
                    <span className="font-mono text-amber-300">{Math.round(colourMix * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={colourMix}
                    onChange={(e) =>
                      updateAudioFx({
                        colour: { ...audioFx.colour, enabled: true, mix: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-amber-400"
                  />
                </div>
              </div>
            </div>

            {/* 3. Space / Reverb */}
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Waves className="h-4 w-4 text-sky-400" />
                  <h3 className="text-sm font-semibold text-white">Space / Reverb</h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateAudioFx({
                      reverb: { ...audioFx.reverb, enabled: !audioFx.reverb.enabled },
                    })
                  }
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    audioFx.reverb.enabled
                      ? "bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/40"
                      : "bg-white/10 text-slate-400"
                  }`}
                >
                  {audioFx.reverb.enabled ? "BẬT" : "TẮT"}
                </button>
              </div>

              <div className="mb-3 flex flex-wrap gap-1.5">
                {REVERB_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      updateAudioFx({
                        reverb: {
                          ...audioFx.reverb,
                          enabled: true,
                          preset: preset.id,
                          wet: preset.wet,
                          roomSize: preset.roomSize,
                          preDelayMs: preset.preDelayMs,
                          dampingHz: preset.dampingHz,
                          lowCutHz: preset.lowCutHz,
                        },
                      })
                    }
                    className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                      audioFx.reverb.preset === preset.id && audioFx.reverb.enabled
                        ? "bg-sky-400 text-slate-950"
                        : "bg-white/[0.06] text-slate-300 hover:bg-white/12"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="space-y-3 text-xs text-slate-300">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Độ vang (Wet Mix)</span>
                    <span className="font-mono text-sky-300">{Math.round(audioFx.reverb.wet * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={audioFx.reverb.wet}
                    onChange={(e) =>
                      updateAudioFx({
                        reverb: { ...audioFx.reverb, enabled: true, wet: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-sky-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Kích thước phòng (Size)</span>
                    <span className="font-mono text-sky-300">{Math.round(audioFx.reverb.roomSize * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={audioFx.reverb.roomSize}
                    onChange={(e) =>
                      updateAudioFx({
                        reverb: { ...audioFx.reverb, enabled: true, roomSize: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-sky-400"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="mb-1 flex justify-between">
                      <span>Pre-delay</span>
                      <span className="font-mono text-sky-300">{audioFx.reverb.preDelayMs ?? 14} ms</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={150}
                      step={2}
                      value={audioFx.reverb.preDelayMs ?? 14}
                      onChange={(e) =>
                        updateAudioFx({
                          reverb: { ...audioFx.reverb, enabled: true, preDelayMs: Number(e.target.value) },
                        })
                      }
                      className="w-full accent-sky-400"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between">
                      <span>High-Cut Damping</span>
                      <span className="font-mono text-sky-300">
                        {((audioFx.reverb.dampingHz ?? 7500) / 1000).toFixed(1)}kHz
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1800}
                      max={14000}
                      step={200}
                      value={audioFx.reverb.dampingHz ?? 7500}
                      onChange={(e) =>
                        updateAudioFx({
                          reverb: { ...audioFx.reverb, enabled: true, dampingHz: Number(e.target.value) },
                        })
                      }
                      className="w-full accent-sky-400"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 4. Spatial & 8D + Crossfeed */}
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Orbit className="h-4 w-4 text-violet-400" />
                  <h3 className="text-sm font-semibold text-white">Spatial 8D &amp; Headphone</h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateAudioFx({
                      spatial8d: { ...audioFx.spatial8d, enabled: !audioFx.spatial8d.enabled },
                    })
                  }
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    audioFx.spatial8d.enabled
                      ? "bg-violet-500/25 text-violet-300 ring-1 ring-violet-400/40"
                      : "bg-white/10 text-slate-400"
                  }`}
                >
                  {audioFx.spatial8d.enabled ? "8D BẬT" : "8D TẮT"}
                </button>
              </div>

              <div className="space-y-3 text-xs text-slate-300">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Tốc độ xoay (Rotation Speed)</span>
                    <span className="font-mono text-violet-300">{audioFx.spatial8d.speed.toFixed(2)} Hz</span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.5}
                    step={0.01}
                    value={audioFx.spatial8d.speed}
                    onChange={(e) =>
                      updateAudioFx({
                        spatial8d: { ...audioFx.spatial8d, enabled: true, speed: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-violet-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Độ rộng 8D (Depth &amp; Rear Shadow)</span>
                    <span className="font-mono text-violet-300">{Math.round(audioFx.spatial8d.depth * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={audioFx.spatial8d.depth}
                    onChange={(e) =>
                      updateAudioFx({
                        spatial8d: { ...audioFx.spatial8d, enabled: true, depth: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-violet-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Không gian 8D (Ambience Send)</span>
                    <span className="font-mono text-violet-300">
                      {Math.round((audioFx.spatial8d.reverbSend ?? 0.35) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.05}
                    value={audioFx.spatial8d.reverbSend ?? 0.35}
                    onChange={(e) =>
                      updateAudioFx({
                        spatial8d: { ...audioFx.spatial8d, enabled: true, reverbSend: Number(e.target.value) },
                      })
                    }
                    className="w-full accent-violet-400"
                  />
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(audioFx.spatial8d.crossfeed)}
                      onChange={(e) =>
                        updateAudioFx({
                          spatial8d: { ...audioFx.spatial8d, crossfeed: e.target.checked },
                        })
                      }
                      className="accent-violet-400"
                    />
                    BS2B Crossfeed (700 Hz / 4.5 dB)
                  </label>

                  <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(audioFx.spatial8d.mono)}
                      onChange={(e) =>
                        updateAudioFx({
                          spatial8d: { ...audioFx.spatial8d, mono: e.target.checked },
                        })
                      }
                      className="accent-violet-400"
                    />
                    Mono Fold-down
                  </label>
                </div>
              </div>
            </div>

            {/* 5. Dynamics / Loudness Boost & Peak Limiter */}
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <h3 className="text-sm font-semibold text-white">Loudness Boost &amp; Peak Limiter</h3>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateAudioFx({
                      dynamics: { ...audioFx.dynamics, enabled: !audioFx.dynamics.enabled },
                    })
                  }
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    audioFx.dynamics.enabled
                      ? "bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-400/40"
                      : "bg-white/10 text-slate-400"
                  }`}
                >
                  {audioFx.dynamics.enabled ? "BOOST BẬT" : "BOOST TẮT"}
                </button>
              </div>

              <div className="space-y-4 text-xs text-slate-300">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>Cường độ nén &amp; Bù âm lượng (Compression + Makeup)</span>
                    <span className="font-mono text-emerald-300">
                      {Math.round(audioFx.dynamics.leveling * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={audioFx.dynamics.leveling}
                    onChange={(e) =>
                      updateAudioFx({
                        dynamics: {
                          ...audioFx.dynamics,
                          enabled: true,
                          leveling: Number(e.target.value),
                        },
                      })
                    }
                    className="w-full accent-emerald-400"
                  />
                  <p className="mt-1 text-[11px] text-slate-400">
                    Mặc định tắt để giữ nguyên độ động và lực Bass Boost tự nhiên của bản nhạc.
                  </p>
                </div>

                <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-black/25 px-3 py-2.5">
                  <div>
                    <div className="font-medium text-white">Brickwall Peak Limiter (-0.8 dBFS)</div>
                    <div className="text-[11px] text-slate-400">
                      Chống vỡ tiếng kỹ thuật số khi đẩy EQ/Colour mạnh
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={audioFx.dynamics.limiter}
                    onChange={(e) =>
                      updateAudioFx({
                        dynamics: { ...audioFx.dynamics, limiter: e.target.checked },
                      })
                    }
                    className="h-4 w-4 accent-emerald-400"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
