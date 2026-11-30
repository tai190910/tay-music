import React, { useEffect, useRef } from "react";
import { computeEqResponseCurve } from "../audio/biquadMath";

interface SpectrumAnalyzerCanvasProps {
  getSpectrumAnalyser: () => AnalyserNode | null;
  getChannelAnalysers: () => { left: AnalyserNode; right: AnalyserNode } | null;
  isPlaying: boolean;
  isActive: boolean;
  eqGains: number[];
  eqEnabled: boolean;
  isBypassed: boolean;
}

const MIN_HZ = 20;
const MAX_HZ = 20000;
const GRID_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const GRID_LABELS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];
const SPEC_MIN_DB = -96;
const SPEC_MAX_DB = 0;
const PEAK_HOLD_MS = 1200;
const PEAK_FALL_DB_PER_SEC = 24;
const BAR_COUNT = 72;

function computeChannelRmsAndPeakDb(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): {
  rmsDb: number;
  peakDb: number;
} {
  analyser.getFloatTimeDomainData(buf);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const abs = Math.abs(buf[i]);
    if (abs > peak) peak = abs;
    sumSq += buf[i] * buf[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, buf.length));
  const rmsDb = rms > 1e-6 ? Math.max(-72, 20 * Math.log10(rms)) : -72;
  const peakDb = peak > 1e-6 ? Math.max(-72, 20 * Math.log10(peak)) : -72;
  return { rmsDb, peakDb };
}

export const SpectrumAnalyzerCanvas: React.FC<SpectrumAnalyzerCanvasProps> = ({
  getSpectrumAnalyser,
  getChannelAnalysers,
  isPlaying,
  isActive,
  eqGains,
  eqEnabled,
  isBypassed,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const eqGainsRef = useRef(eqGains);
  const eqEnabledRef = useRef(eqEnabled);
  const isBypassedRef = useRef(isBypassed);

  eqGainsRef.current = eqGains;
  eqEnabledRef.current = eqEnabled;
  isBypassedRef.current = isBypassed;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !isActive) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let disposed = false;

    const peakHolds = new Float32Array(BAR_COUNT).fill(SPEC_MIN_DB);
    const peakTimes = new Float64Array(BAR_COUNT).fill(0);
    const smoothedBars = new Float32Array(BAR_COUNT).fill(SPEC_MIN_DB);

    let meterPeakL = -60;
    let meterPeakR = -60;
    let meterPeakTimeL = 0;
    let meterPeakTimeR = 0;
    let clipUntilL = 0;
    let clipUntilR = 0;
    let lastFrameMs = performance.now();

    let freqBuf: Float32Array<ArrayBuffer> | null = null;
    let timeBufL: Float32Array<ArrayBuffer> | null = null;
    let timeBufR: Float32Array<ArrayBuffer> | null = null;

    const freqToX = (hz: number, left: number, plotW: number) => {
      const clamped = Math.max(MIN_HZ, Math.min(MAX_HZ, hz));
      const norm = (Math.log(clamped) - Math.log(MIN_HZ)) / (Math.log(MAX_HZ) - Math.log(MIN_HZ));
      return left + norm * plotW;
    };

    const dbToY = (db: number, top: number, plotH: number, minDb: number, maxDb: number) => {
      const norm = (db - minDb) / (maxDb - minDb);
      return top + (1 - Math.max(0, Math.min(1, norm))) * plotH;
    };

    const drawFrame = (nowMs: number, sampleLive: boolean) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cssW = canvas.clientWidth || 640;
      const cssH = canvas.clientHeight || 176;
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = "rgba(10, 14, 22, 0.92)";
      ctx.fillRect(0, 0, cssW, cssH);

      const meterPanelW = 46;
      const padLeft = 30;
      const padTop = 12;
      const padBottom = 22;
      const plotW = Math.max(120, cssW - padLeft - meterPanelW - 10);
      const plotH = Math.max(60, cssH - padTop - padBottom);

      // Horizontal dB grid lines
      ctx.lineWidth = 1;
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const dbTick of [0, -24, -48, -72]) {
        const y = dbToY(dbTick, padTop, plotH, SPEC_MIN_DB, SPEC_MAX_DB);
        ctx.strokeStyle = dbTick === 0 ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.06)";
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
        ctx.fillStyle = "rgba(180, 195, 215, 0.55)";
        ctx.fillText(`${dbTick}`, padLeft - 5, y);
      }

      // Vertical frequency grid lines
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let i = 0; i < GRID_FREQS.length; i += 1) {
        const x = freqToX(GRID_FREQS[i], padLeft, plotW);
        ctx.strokeStyle = "rgba(255,255,255,0.06)";
        ctx.beginPath();
        ctx.moveTo(x, padTop);
        ctx.lineTo(x, padTop + plotH);
        ctx.stroke();
        ctx.fillStyle = "rgba(180, 195, 215, 0.65)";
        ctx.fillText(GRID_LABELS[i], x, padTop + plotH + 5);
      }

      // Live Spectrum Sampling (+3.5 dB/oct perceptual tilt around 1 kHz)
      const specAnalyser = sampleLive ? getSpectrumAnalyser() : null;
      if (specAnalyser) {
        const binCount = specAnalyser.frequencyBinCount;
        if (!freqBuf || freqBuf.length !== binCount) {
          freqBuf = new Float32Array(new ArrayBuffer(binCount * Float32Array.BYTES_PER_ELEMENT));
        }
        specAnalyser.getFloatFrequencyData(freqBuf);
        const sampleRate = specAnalyser.context.sampleRate || 48000;
        const binHz = sampleRate / (binCount * 2);

        const logMin = Math.log(MIN_HZ);
        const logSpan = Math.log(MAX_HZ) - logMin;

        for (let b = 0; b < BAR_COUNT; b += 1) {
          const f0 = Math.exp(logMin + (b / BAR_COUNT) * logSpan);
          const f1 = Math.exp(logMin + ((b + 1) / BAR_COUNT) * logSpan);
          const fMid = Math.sqrt(f0 * f1);
          const bin0 = Math.max(1, Math.floor(f0 / binHz));
          const bin1 = Math.min(binCount - 1, Math.max(bin0, Math.ceil(f1 / binHz)));

          let peakBinDb = SPEC_MIN_DB;
          for (let k = bin0; k <= bin1; k += 1) {
            const v = freqBuf[k];
            if (Number.isFinite(v) && v > peakBinDb) peakBinDb = v;
          }

          // +3.5 dB/octave pink tilt relative to 1 kHz (matching AudioSpectrum.kt)
          const tiltDb = 3.5 * Math.log2(fMid / 1000);
          const tiltedDb = Math.max(SPEC_MIN_DB, Math.min(SPEC_MAX_DB, peakBinDb + tiltDb + 8));

          smoothedBars[b] = smoothedBars[b] * 0.45 + tiltedDb * 0.55;

          if (tiltedDb >= peakHolds[b]) {
            peakHolds[b] = tiltedDb;
            peakTimes[b] = nowMs;
          } else if (nowMs - peakTimes[b] > PEAK_HOLD_MS) {
            peakHolds[b] = Math.max(tiltedDb, peakHolds[b] - PEAK_FALL_DB_PER_SEC * dtSec);
          }
        }
      } else {
        for (let b = 0; b < BAR_COUNT; b += 1) {
          smoothedBars[b] = Math.max(SPEC_MIN_DB, smoothedBars[b] - 42 * dtSec);
          peakHolds[b] = Math.max(SPEC_MIN_DB, peakHolds[b] - PEAK_FALL_DB_PER_SEC * dtSec);
        }
      }

      // Draw Spectrum Fill + Peak Hold Caps
      const barGrad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      barGrad.addColorStop(0, "rgba(251, 146, 60, 0.92)");
      barGrad.addColorStop(0.35, "rgba(56, 189, 248, 0.85)");
      barGrad.addColorStop(1, "rgba(16, 185, 129, 0.45)");

      const barGap = 1.5;
      const barSlotW = plotW / BAR_COUNT;
      const barW = Math.max(1.5, barSlotW - barGap);

      for (let b = 0; b < BAR_COUNT; b += 1) {
        const x = padLeft + b * barSlotW + barGap * 0.5;
        const valDb = smoothedBars[b];
        if (valDb > SPEC_MIN_DB + 0.5) {
          const y = dbToY(valDb, padTop, plotH, SPEC_MIN_DB, SPEC_MAX_DB);
          const h = padTop + plotH - y;
          ctx.fillStyle = barGrad;
          ctx.fillRect(x, y, barW, h);
        }

        const capDb = peakHolds[b];
        if (capDb > SPEC_MIN_DB + 1.5) {
          const capY = dbToY(capDb, padTop, plotH, SPEC_MIN_DB, SPEC_MAX_DB);
          ctx.fillStyle = "rgba(248, 250, 252, 0.82)";
          ctx.fillRect(x, capY - 1, barW, 1.5);
        }
      }

      // Composite RBJ EQ Response Curve Overlay (+-12 dB centered on plot)
      const curve = computeEqResponseCurve(eqGainsRef.current, 110, MIN_HZ, MAX_HZ);
      const eqActive = eqEnabledRef.current && !isBypassedRef.current;
      const midY = padTop + plotH * 0.5;

      // 0 dB EQ reference line
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, midY);
      ctx.lineTo(padLeft + plotW, midY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < curve.length; i += 1) {
        const pt = curve[i];
        const x = freqToX(pt.freqHz, padLeft, plotW);
        const clampedDb = Math.max(-14, Math.min(14, pt.db));
        const y = midY - (clampedDb / 14) * (plotH * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = eqActive ? "rgba(52, 211, 153, 0.96)" : "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = eqActive ? 2.2 : 1.3;
      if (!eqActive) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.restore();

      // Stereo L/R Level Meters + Peak Hold + CLIP LED
      const meterX = padLeft + plotW + 10;
      const meterW = 11;
      const meterGap = 6;
      let rmsL = -60;
      let rmsR = -60;

      const chan = sampleLive ? getChannelAnalysers() : null;
      if (chan) {
        const len = chan.left.fftSize;
        if (!timeBufL || timeBufL.length !== len) {
          timeBufL = new Float32Array(new ArrayBuffer(len * Float32Array.BYTES_PER_ELEMENT));
          timeBufR = new Float32Array(new ArrayBuffer(len * Float32Array.BYTES_PER_ELEMENT));
        }
        const mL = computeChannelRmsAndPeakDb(chan.left, timeBufL);
        const mR = computeChannelRmsAndPeakDb(chan.right, timeBufR!);
        rmsL = mL.rmsDb;
        rmsR = mR.rmsDb;

        if (mL.peakDb >= meterPeakL) {
          meterPeakL = mL.peakDb;
          meterPeakTimeL = nowMs;
        } else if (nowMs - meterPeakTimeL > PEAK_HOLD_MS) {
          meterPeakL = Math.max(-60, meterPeakL - PEAK_FALL_DB_PER_SEC * dtSec);
        }

        if (mR.peakDb >= meterPeakR) {
          meterPeakR = mR.peakDb;
          meterPeakTimeR = nowMs;
        } else if (nowMs - meterPeakTimeR > PEAK_HOLD_MS) {
          meterPeakR = Math.max(-60, meterPeakR - PEAK_FALL_DB_PER_SEC * dtSec);
        }

        if (mL.peakDb >= -0.3) clipUntilL = nowMs + 900;
        if (mR.peakDb >= -0.3) clipUntilR = nowMs + 900;
      } else {
        meterPeakL = Math.max(-60, meterPeakL - PEAK_FALL_DB_PER_SEC * dtSec);
        meterPeakR = Math.max(-60, meterPeakR - PEAK_FALL_DB_PER_SEC * dtSec);
      }

      const meterGrad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      meterGrad.addColorStop(0, "#ef4444");
      meterGrad.addColorStop(0.2, "#f59e0b");
      meterGrad.addColorStop(1, "#10b981");

      const channels = [
        { label: "L", rms: rmsL, peak: meterPeakL, clip: nowMs < clipUntilL, x: meterX },
        { label: "R", rms: rmsR, peak: meterPeakR, clip: nowMs < clipUntilR, x: meterX + meterW + meterGap },
      ];

      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";

      for (const ch of channels) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
        ctx.fillRect(ch.x, padTop, meterW, plotH);

        const levelY = dbToY(ch.rms, padTop, plotH, -60, 0);
        const fillH = Math.max(0, padTop + plotH - levelY);
        ctx.fillStyle = meterGrad;
        ctx.fillRect(ch.x, levelY, meterW, fillH);

        if (ch.peak > -59) {
          const pkY = dbToY(ch.peak, padTop, plotH, -60, 0);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(ch.x, pkY - 1, meterW, 1.5);
        }

        // CLIP LED at top
        ctx.fillStyle = ch.clip ? "#ef4444" : "rgba(255,255,255,0.12)";
        ctx.fillRect(ch.x, padTop - 6, meterW, 4);

        ctx.fillStyle = "rgba(180, 195, 215, 0.7)";
        ctx.fillText(ch.label, ch.x + meterW * 0.5, padTop + plotH + 5);
      }

      ctx.restore();
    };

    const tick = (nowMs: number) => {
      if (disposed) return;
      drawFrame(nowMs, isPlaying);
      if (isPlaying) {
        rafId = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    } else {
      drawFrame(performance.now(), false);
    }

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [getSpectrumAnalyser, getChannelAnalysers, isPlaying, isActive, eqGains, eqEnabled, isBypassed]);

  return (
    <canvas
      ref={canvasRef}
      className="h-[176px] w-full rounded-xl border border-white/10 bg-[#0a0e16]/90 block"
    />
  );
};
