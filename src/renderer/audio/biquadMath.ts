/**
 * RBJ Audio EQ Cookbook biquad math & Mochy 8.5.2 headroom helpers.
 * Pure double-precision math for EQ frequency response curves and auto-preamp calculation.
 */

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_OCTAVE_Q = 1.41;

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface EqResponsePoint {
  freqHz: number;
  db: number;
}

/**
 * Compute normalized RBJ peaking EQ biquad coefficients.
 */
export function peakingCoeffs(
  freqHz: number,
  gainDb: number,
  q: number = EQ_OCTAVE_Q,
  sampleRate: number = 48000,
): BiquadCoeffs {
  if (Math.abs(gainDb) < 1e-4 || freqHz <= 0 || freqHz >= sampleRate * 0.499) {
    return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }
  const a = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));

  const a0 = 1 + alpha / a;
  return {
    b0: (1 + alpha * a) / a0,
    b1: (-2 * cosW) / a0,
    b2: (1 - alpha * a) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha / a) / a0,
  };
}

/**
 * Evaluate single biquad magnitude response in dB at freqHz using half-angle trig form.
 */
export function biquadMagnitudeDb(
  c: BiquadCoeffs,
  freqHz: number,
  sampleRate: number = 48000,
): number {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const sinHalf = Math.sin(w * 0.5);
  const phi = sinHalf * sinHalf;

  const sumB = c.b0 + c.b1 + c.b2;
  const num =
    sumB * sumB -
    4 * (c.b0 * c.b1 + 4 * c.b0 * c.b2 + c.b1 * c.b2) * phi +
    16 * c.b0 * c.b2 * phi * phi;

  const sumA = 1 + c.a1 + c.a2;
  const den =
    sumA * sumA -
    4 * (c.a1 + 4 * c.a2 + c.a1 * c.a2) * phi +
    16 * c.a2 * phi * phi;

  const ratio = Math.max(1e-24, num) / Math.max(1e-24, den);
  return 10 * Math.log10(ratio);
}

/**
 * Compute log-spaced composite EQ response curve across 10 bands (20 Hz .. 20 kHz).
 */
export function computeEqResponseCurve(
  bandsDb: readonly number[],
  samplePoints: number = 128,
  minHz: number = 20,
  maxHz: number = 20000,
  sampleRate: number = 48000,
  q: number = EQ_OCTAVE_Q,
): EqResponsePoint[] {
  const activeFilters: BiquadCoeffs[] = [];
  for (let i = 0; i < EQ_FREQUENCIES.length; i += 1) {
    const gain = bandsDb[i] ?? 0;
    if (Math.abs(gain) >= 0.01) {
      activeFilters.push(peakingCoeffs(EQ_FREQUENCIES[i], gain, q, sampleRate));
    }
  }

  const count = Math.max(2, samplePoints);
  const logMin = Math.log(minHz);
  const logSpan = Math.log(maxHz) - logMin;
  const points: EqResponsePoint[] = new Array(count);

  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const freqHz = Math.exp(logMin + t * logSpan);
    let totalDb = 0;
    for (let j = 0; j < activeFilters.length; j += 1) {
      totalDb += biquadMagnitudeDb(activeFilters[j], freqHz, sampleRate);
    }
    points[i] = { freqHz, db: totalDb };
  }

  return points;
}

/**
 * Mochy 8.5.2 PeakLimiter.boostRoomDb(f):
 * Musical spectral energy rolls off at higher frequencies, allowing 4 dB baseline room
 * below 1 kHz plus +3 dB per octave above 1 kHz.
 */
export function boostRoomDb(freqHz: number): number {
  return 4.0 + 3.0 * Math.max(0, Math.log2(Math.max(freqHz, 1) / 1000));
}

/**
 * Compute automatic preamp trim (<= 0 dB) based on peak composite EQ excess
 * above Mochy 8.5.2 frequency-weighted headroom so bass/mid boosts stay punchy without clipping.
 */
export function computeAutoPreampDb(
  bandsDb: readonly number[],
  eqEnabled: boolean = true,
): number {
  if (!eqEnabled) return 0;

  const curve = computeEqResponseCurve(bandsDb, 64, 25, 18000);
  let maxExcessDb = 0;
  for (let i = 0; i < curve.length; i += 1) {
    const pt = curve[i];
    if (pt.db > 0) {
      const excess = pt.db - boostRoomDb(pt.freqHz);
      if (excess > maxExcessDb) {
        maxExcessDb = excess;
      }
    }
  }

  if (maxExcessDb <= 0.05) return 0;
  return -Math.min(18, Math.round(maxExcessDb * 10) / 10);
}

/**
 * Compute raw peak positive gain (dB) on the composite EQ curve for UI metering.
 */
export function computeEqPeakBoostDb(
  bandsDb: readonly number[],
  eqEnabled: boolean = true,
): number {
  if (!eqEnabled) return 0;
  const curve = computeEqResponseCurve(bandsDb, 64, 20, 20000);
  let peak = 0;
  for (let i = 0; i < curve.length; i += 1) {
    if (curve[i].db > peak) peak = curve[i].db;
  }
  return Math.round(peak * 10) / 10;
}
