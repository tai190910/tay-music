// src/renderer/audio/transitionCurves.ts

export type TransitionCurve = "equal-power" | "slow-lofi" | "fast-cut" | "linear";

export interface TransitionCurveOption {
  id: TransitionCurve;
  label: string;
  description: string;
}

export const TRANSITION_CURVE_OPTIONS: TransitionCurveOption[] = [
  {
    id: "equal-power",
    label: "Equal-Power",
    description: "Cân bằng năng lượng mượt mà, không bị tụt âm lượng ở đoạn giữa",
  },
  {
    id: "slow-lofi",
    label: "Slow Lofi",
    description: "Hòa trộn chậm hình chữ S, êm ái cho Lofi, Chill và Ballad",
  },
  {
    id: "fast-cut",
    label: "Fast Cut",
    description: "Giữ lực bài cũ lâu hơn rồi chuyển dứt khoát sang bài mới",
  },
  {
    id: "linear",
    label: "Linear",
    description: "Tăng giảm tuyến tính đều nhau theo thời gian",
  },
];

export function normalizeTransitionCurve(raw: unknown): TransitionCurve {
  if (raw === "slow-lofi" || raw === "fast-cut" || raw === "linear" || raw === "equal-power") {
    return raw;
  }
  return "equal-power";
}

export function evaluateTransitionGains(
  curve: TransitionCurve,
  progress: number
): { outGain: number; inGain: number } {
  const t = Math.max(0, Math.min(1, progress));

  switch (curve) {
    case "slow-lofi": {
      const s = t * t * (3 - 2 * t);
      return {
        outGain: Math.max(0, Math.min(1, Math.pow(1 - s, 1.35))),
        inGain: Math.max(0, Math.min(1, Math.pow(s, 1.35))),
      };
    }
    case "fast-cut": {
      const outGain =
        t < 0.7 ? 1 - 0.15 * (t / 0.7) : 0.85 * (1 - (t - 0.7) / 0.3);
      const inGain =
        t < 0.3 ? (t / 0.3) * 0.25 : 0.25 + 0.75 * ((t - 0.3) / 0.7);
      return {
        outGain: Math.max(0, Math.min(1, outGain)),
        inGain: Math.max(0, Math.min(1, inGain)),
      };
    }
    case "linear":
      return {
        outGain: 1 - t,
        inGain: t,
      };
    case "equal-power":
    default:
      return {
        outGain: Math.max(0, Math.min(1, Math.cos((t * Math.PI) / 2))),
        inGain: Math.max(0, Math.min(1, Math.sin((t * Math.PI) / 2))),
      };
  }
}
