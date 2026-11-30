// src/renderer/components/AudioVisualizer.tsx

import React, { useEffect, useRef } from "react";

interface AudioVisualizerProps {
  analyser: AnalyserNode | null;
  isPlaying: boolean;
  accentRgb?: [number, number, number];
  variant?: "lab" | "fullscreen";
  className?: string;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  analyser,
  isPlaying,
  accentRgb = [250, 35, 59],
  variant = "fullscreen",
  className = "",
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothBinsRef = useRef<Float32Array>(new Float32Array(36));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(100, Math.round(rect.width * dpr));
      const h = Math.max(24, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    resizeCanvas();
    const ro = new ResizeObserver(resizeCanvas);
    ro.observe(canvas);

    const barCount = variant === "lab" ? 36 : 32;
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    let rafId: number | null = null;
    const [r, g, b] = accentRgb;

    const drawFrame = (live: boolean) => {
      resizeCanvas();
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.clearRect(0, 0, w, h);

      if (live && analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
      }

      const gap = variant === "lab" ? 5 : 4;
      const totalGap = gap * (barCount - 1);
      const barWidth = Math.max(2, (w - totalGap) / barCount);
      const bins = smoothBinsRef.current;
      const maxUsableBin = freqData ? Math.max(12, Math.floor(freqData.length * 0.72)) : 12;

      const grad = ctx2d.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.55)`);
      grad.addColorStop(0.55, `rgba(${Math.min(255, r + 35)}, ${Math.min(255, g + 35)}, ${Math.min(255, b + 35)}, 0.88)`);
      grad.addColorStop(1, "rgba(255, 255, 255, 0.94)");
      ctx2d.fillStyle = grad;

      for (let i = 0; i < barCount; i++) {
        let target = 0.08;
        if (live && freqData) {
          // Logarithmic distribution emphasizes bass & vocal range naturally
          const normIdx = Math.pow(i / Math.max(1, barCount - 1), 1.35);
          const binIdx = Math.min(maxUsableBin - 1, Math.floor(normIdx * maxUsableBin));
          const nextBin = Math.min(maxUsableBin - 1, binIdx + 1);
          const raw = (freqData[binIdx] * 0.7 + freqData[nextBin] * 0.3) / 255;
          target = Math.max(0.08, Math.min(1, raw * 1.12));
        }

        const prev = bins[i] ?? 0.08;
        bins[i] = live ? prev + (target - prev) * 0.34 : prev * 0.72 + 0.08 * 0.28;

        const barH = Math.max(3, Math.round(bins[i] * (h - 6)));
        const x = i * (barWidth + gap);
        const y = variant === "lab" ? h - barH - 2 : (h - barH) / 2;
        const radius = Math.min(barWidth / 2, barH / 2, 4);

        ctx2d.beginPath();
        ctx2d.roundRect(x, y, barWidth, barH, radius);
        ctx2d.fill();
      }

      if (live && isPlaying) {
        rafId = window.requestAnimationFrame(() => drawFrame(true));
      }
    };

    if (isPlaying && analyser) {
      rafId = window.requestAnimationFrame(() => drawFrame(true));
    } else {
      drawFrame(false);
    }

    return () => {
      ro.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [analyser, isPlaying, accentRgb, variant]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`w-full block ${className}`}
    />
  );
};
