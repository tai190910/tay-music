import {
  EQ_FREQUENCIES,
  EQ_OCTAVE_Q,
  computeAutoPreampDb,
} from "./biquadMath";

export { EQ_FREQUENCIES, EQ_OCTAVE_Q, computeAutoPreampDb };

export const EQ_LABELS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"] as const;

export interface EqPreset {
  id: string;
  label: string;
  gains: number[];
}

export const EQ_PRESETS: EqPreset[] = [
  { id: "flat", label: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", label: "Bass Boost", gains: [7.5, 6.5, 4.5, 2.0, 0, -0.5, 0, 1.0, 1.5, 1.0] },
  { id: "sub_punch", label: "Sub Punch", gains: [9.0, 7.0, 3.0, 0, -1.0, 0, 1.0, 2.0, 2.5, 2.0] },
  { id: "lofi", label: "Lofi Ấm", gains: [3.5, 3.0, 2.0, 1.0, 0.5, -0.5, -2.0, -3.5, -5.0, -6.5] },
  { id: "vocal", label: "Vocal Rõ", gains: [-2.5, -2.0, -1.0, 1.5, 3.5, 4.5, 4.0, 2.5, 1.0, -0.5] },
  { id: "rock", label: "Rock", gains: [5.0, 4.0, 2.0, -1.5, -2.0, 1.0, 3.5, 4.5, 5.0, 4.0] },
  { id: "edm", label: "EDM / Club", gains: [6.5, 5.5, 3.0, 0, -1.5, 0.5, 2.5, 4.0, 5.5, 5.0] },
  { id: "jazz", label: "Jazz", gains: [3.0, 2.5, 1.5, 1.0, -0.5, 0.5, 2.0, 3.0, 3.5, 2.5] },
  { id: "classical", label: "Classical", gains: [3.5, 2.5, 1.0, 0, 0, 0.5, 1.5, 3.0, 4.0, 4.5] },
  { id: "air", label: "Air & Sparkle", gains: [-1.0, -0.5, 0, 0, 0.5, 1.5, 3.0, 5.0, 6.5, 7.5] },
  { id: "night", label: "Đêm Khuya", gains: [2.5, 2.0, 1.0, 0, -0.5, -1.0, -2.0, -2.5, -3.5, -4.5] },
  { id: "vshape", label: "V-Shape", gains: [6.0, 5.0, 2.5, -1.5, -2.5, -1.5, 1.5, 4.0, 5.5, 6.0] },
];

export type ColourMode = "tape" | "tube" | "clip";

export interface ReverbPreset {
  id: string;
  label: string;
  wet: number;
  roomSize: number;
  decaySec: number;
  dampingHz: number;
  preDelayMs: number;
  lowCutHz: number;
}

export const REVERB_PRESETS: ReverbPreset[] = [
  { id: "room", label: "Room", wet: 0.24, roomSize: 0.35, decaySec: 1.0, dampingHz: 7500, preDelayMs: 12, lowCutHz: 180 },
  { id: "studio", label: "Studio", wet: 0.22, roomSize: 0.28, decaySec: 0.85, dampingHz: 8500, preDelayMs: 8, lowCutHz: 220 },
  { id: "plate", label: "Plate", wet: 0.32, roomSize: 0.52, decaySec: 1.65, dampingHz: 9500, preDelayMs: 18, lowCutHz: 200 },
  { id: "hall", label: "Concert Hall", wet: 0.38, roomSize: 0.72, decaySec: 2.35, dampingHz: 6200, preDelayMs: 32, lowCutHz: 150 },
  { id: "cathedral", label: "Cathedral", wet: 0.48, roomSize: 0.92, decaySec: 3.6, dampingHz: 4800, preDelayMs: 48, lowCutHz: 130 },
  { id: "dreamy", label: "Dreamy", wet: 0.52, roomSize: 0.86, decaySec: 3.2, dampingHz: 4200, preDelayMs: 65, lowCutHz: 180 },
];

export interface AudioFxState {
  bypass: boolean;
  eq: {
    enabled: boolean;
    preset: string;
    gains: number[];
    preampDb?: number;
    autoPreamp?: boolean;
  };
  colour: {
    enabled: boolean;
    warmth: number; // 0..1 (Drive 0..30 dB)
    mode?: ColourMode;
    tone?: number; // -1..1 (800 Hz Tilt)
    mix?: number; // 0..1
  };
  reverb: {
    enabled: boolean;
    preset?: string;
    wet: number; // 0..0.85
    roomSize: number; // 0.1..1.0
    preDelayMs?: number; // 0..150 ms
    dampingHz?: number; // 1800..14000 Hz
    lowCutHz?: number; // 60..600 Hz
  };
  spatial8d: {
    enabled: boolean;
    speed: number; // 0.05..0.5 Hz
    depth: number; // 0..1.0
    reverbSend?: number; // 0..0.85
    crossfeed?: boolean; // BS2B headphone crossfeed (700 Hz / 4.5 dB)
    mono?: boolean; // Mono fold-down
  };
  dynamics: {
    enabled: boolean;
    leveling: number; // 0..1
    limiter: boolean;
  };
}

export const DEFAULT_AUDIO_FX_STATE: AudioFxState = {
  bypass: false,
  eq: {
    enabled: false,
    preset: "flat",
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    preampDb: 0,
    autoPreamp: true,
  },
  colour: {
    enabled: false,
    warmth: 0.48,
    mode: "tape",
    tone: -0.15,
    mix: 0.8,
  },
  reverb: {
    enabled: false,
    preset: "room",
    wet: 0.28,
    roomSize: 0.45,
    preDelayMs: 14,
    dampingHz: 7500,
    lowCutHz: 180,
  },
  spatial8d: {
    enabled: false,
    speed: 0.15,
    depth: 0.85,
    reverbSend: 0.35,
    crossfeed: false,
    mono: false,
  },
  dynamics: {
    enabled: false,
    leveling: 0.42,
    limiter: true,
  },
};

export const AUDIO_FX_STORAGE_KEY = "tay_music_audio_fx";

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

export function sanitizeAudioFxState(raw: unknown): AudioFxState {
  const src = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const rawEq = src.eq && typeof src.eq === "object" ? src.eq : {};
  const rawGains = Array.isArray(rawEq.gains) ? rawEq.gains : [];
  const gains = EQ_FREQUENCIES.map((_, i) =>
    Math.round(clampNum(rawGains[i], -12, 12, DEFAULT_AUDIO_FX_STATE.eq.gains[i]) * 10) / 10,
  );

  const rawColour = src.colour && typeof src.colour === "object" ? src.colour : {};
  const rawMode = rawColour.mode;
  const colourMode: ColourMode =
    rawMode === "tube" || rawMode === "clip" || rawMode === "tape" ? rawMode : "tape";

  const rawReverb = src.reverb && typeof src.reverb === "object" ? src.reverb : {};
  const rawSpatial = src.spatial8d && typeof src.spatial8d === "object" ? src.spatial8d : {};
  const rawDyn = src.dynamics && typeof src.dynamics === "object" ? src.dynamics : {};

  return {
    bypass: Boolean(src.bypass),
    eq: {
      enabled: Boolean(rawEq.enabled),
      preset: typeof rawEq.preset === "string" && rawEq.preset.trim() ? rawEq.preset.trim() : "custom",
      gains,
      preampDb: Math.round(clampNum(rawEq.preampDb, -12, 12, 0) * 10) / 10,
      autoPreamp: rawEq.autoPreamp === undefined ? true : Boolean(rawEq.autoPreamp),
    },
    colour: {
      enabled: Boolean(rawColour.enabled),
      warmth: clampNum(rawColour.warmth, 0, 1, DEFAULT_AUDIO_FX_STATE.colour.warmth),
      mode: colourMode,
      tone: Math.round(clampNum(rawColour.tone, -1, 1, DEFAULT_AUDIO_FX_STATE.colour.tone ?? 0) * 100) / 100,
      mix: clampNum(rawColour.mix, 0, 1, DEFAULT_AUDIO_FX_STATE.colour.mix ?? 0.8),
    },
    reverb: {
      enabled: Boolean(rawReverb.enabled),
      preset: typeof rawReverb.preset === "string" && rawReverb.preset.trim() ? rawReverb.preset.trim() : "room",
      wet: clampNum(rawReverb.wet, 0, 0.85, DEFAULT_AUDIO_FX_STATE.reverb.wet),
      roomSize: clampNum(rawReverb.roomSize, 0.1, 1.0, DEFAULT_AUDIO_FX_STATE.reverb.roomSize),
      preDelayMs: Math.round(clampNum(rawReverb.preDelayMs, 0, 150, DEFAULT_AUDIO_FX_STATE.reverb.preDelayMs ?? 14)),
      dampingHz: Math.round(clampNum(rawReverb.dampingHz, 1800, 14000, DEFAULT_AUDIO_FX_STATE.reverb.dampingHz ?? 7500)),
      lowCutHz: Math.round(clampNum(rawReverb.lowCutHz, 60, 600, DEFAULT_AUDIO_FX_STATE.reverb.lowCutHz ?? 180)),
    },
    spatial8d: {
      enabled: Boolean(rawSpatial.enabled),
      speed: clampNum(rawSpatial.speed, 0.05, 0.5, DEFAULT_AUDIO_FX_STATE.spatial8d.speed),
      depth: clampNum(rawSpatial.depth, 0, 1.0, DEFAULT_AUDIO_FX_STATE.spatial8d.depth),
      reverbSend: clampNum(rawSpatial.reverbSend, 0, 0.85, DEFAULT_AUDIO_FX_STATE.spatial8d.reverbSend ?? 0.35),
      crossfeed: Boolean(rawSpatial.crossfeed),
      mono: Boolean(rawSpatial.mono),
    },
    dynamics: {
      enabled: rawDyn.enabled === undefined ? DEFAULT_AUDIO_FX_STATE.dynamics.enabled : Boolean(rawDyn.enabled),
      leveling: clampNum(rawDyn.leveling, 0, 1, DEFAULT_AUDIO_FX_STATE.dynamics.leveling),
      limiter: rawDyn.limiter === undefined ? DEFAULT_AUDIO_FX_STATE.dynamics.limiter : Boolean(rawDyn.limiter),
    },
  };
}

export function readAudioFxState(): AudioFxState {
  try {
    const raw = localStorage.getItem(AUDIO_FX_STORAGE_KEY);
    if (!raw) return DEFAULT_AUDIO_FX_STATE;
    return sanitizeAudioFxState(JSON.parse(raw));
  } catch {
    return DEFAULT_AUDIO_FX_STATE;
  }
}

export function saveAudioFxState(state: AudioFxState): void {
  try {
    localStorage.setItem(AUDIO_FX_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

/**
 * Mochy 8.5.2 colour.h Saturation curves:
 * - Drive 0..30 dB -> d = 10^(driveDb / 20)
 * - Output level = 1 / d^0.6 for perceptual loudness matching
 * - Tape: symmetric tanh; Tube: asymmetric bias = 0.30; Clip: soft/cubic saturation
 */
function makeSaturationCurve(warmth: number, mode: ColourMode): Float32Array<ArrayBuffer> {
  const samples = 4096;
  const curve = new Float32Array(new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT));
  if (warmth <= 0.001) {
    for (let i = 0; i < samples; i += 1) {
      curve[i] = (i * 2) / (samples - 1) - 1;
    }
    return curve;
  }

  const driveDb = warmth * 30.0;
  const d = Math.pow(10, driveDb / 20.0);
  const level = 1.0 / Math.pow(d, 0.6);
  const tubeBias = 0.3;
  const tubeDc = Math.tanh(tubeBias * d);

  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / (samples - 1) - 1;
    let y = x;
    if (mode === "tape") {
      y = Math.tanh(x * d) * level;
    } else if (mode === "tube") {
      y = (Math.tanh((x + tubeBias) * d) - tubeDc) * level;
    } else {
      const xd = x * d;
      const clamped = Math.max(-1.0, Math.min(1.0, xd));
      y = (clamped - (clamped * clamped * clamped) * 0.25) * 1.15 * level;
    }
    curve[i] = Math.max(-1.25, Math.min(1.25, y));
  }
  return curve;
}

// Early reflection tap timings (ms) and gains from Mochy 8.5.2 space.h
const EARLY_MS_L = [3.1, 7.9, 11.3, 15.7, 19.1, 23.9, 29.3, 33.1, 41.3, 47.9, 55.3, 63.7];
const EARLY_MS_R = [4.3, 6.7, 12.9, 14.1, 21.7, 25.3, 27.1, 36.7, 39.9, 51.1, 53.9, 67.3];
const EARLY_GAINS = [0.85, 0.72, 0.68, 0.56, 0.5, 0.44, 0.38, 0.33, 0.28, 0.23, 0.19, 0.15];

/**
 * Build a stereo impulse response seeded with Mochy 8.5.2 space.h early reflection taps
 * plus diffused velvet-noise tail normalized by sqrt(1.5 / decaySec).
 */
function buildSpaceImpulseResponse(
  ctx: AudioContext,
  roomSize: number,
  decaySec: number,
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const effectiveDecay = Math.max(0.4, decaySec * (0.45 + roomSize * 0.75));
  const length = Math.min(sampleRate * 5, Math.max(Math.floor(sampleRate * 0.6), Math.floor(sampleRate * effectiveDecay * 1.15)));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  const wetNorm = Math.sqrt(1.5 / effectiveDecay) * 0.42;

  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    const earlyMs = ch === 0 ? EARLY_MS_L : EARLY_MS_R;
    const roomTimeScale = 0.5 + roomSize * 0.75;

    for (let tap = 0; tap < earlyMs.length; tap += 1) {
      const idx = Math.floor(((earlyMs[tap] * roomTimeScale) / 1000) * sampleRate);
      if (idx > 0 && idx < length) {
        const sign = (tap + ch) % 2 === 0 ? 1 : -1;
        data[idx] += sign * EARLY_GAINS[tap] * 0.32;
      }
    }

    let prev = 0;
    let seed = ch === 0 ? 0x9e3779b9 : 0x85ebca6b;
    const dampCoeff = Math.max(0.18, 0.62 - roomSize * 0.22);
    const tailStart = Math.floor(sampleRate * 0.018);

    for (let i = tailStart; i < length; i += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const white = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      const env = Math.exp((-6.2 * (i - tailStart)) / Math.max(1, length - tailStart));
      prev = prev * (1 - dampCoeff) + white * dampCoeff;
      data[i] += prev * env * wetNorm;
    }
  }

  return buffer;
}

const attachedElements = new WeakSet<HTMLMediaElement>();

export class AudioFxEngine {
  private ctx: AudioContext;
  private inputBus: GainNode;
  private bypassGain: GainNode;
  private fxWetBusGain: GainNode;

  // Stage 1: Preamp & 10-band Peaking EQ
  private preampGain: GainNode;
  private eqFilters: BiquadFilterNode[];

  // Stage 2: Colour / Saturation (Tape / Tube / Clip) + 800 Hz Tilt Tone
  private colourDryGain: GainNode;
  private colourWetGain: GainNode;
  private colourMerge: GainNode;
  private waveShaper: WaveShaperNode;
  private tiltLowShelf: BiquadFilterNode;
  private tiltHighShelf: BiquadFilterNode;

  // Stage 3: Space / Reverb
  private reverbDryGain: GainNode;
  private preDelayNode: DelayNode;
  private reverbLowCut: BiquadFilterNode;
  private convolver: ConvolverNode;
  private reverbDamping: BiquadFilterNode;
  private reverbWetGain: GainNode;
  private reverbMerge: GainNode;

  // Stage 4: Spatial 8D + Rear-Head Shadow + 8D Ambience + BS2B Crossfeed + Mono
  private panner: StereoPannerNode;
  private lfoOsc: OscillatorNode;
  private lfoDepthGain: GainNode;
  private rearShadowLfoGain: GainNode;
  private rearShadowFilter: BiquadFilterNode;
  private eightDConvolver: ConvolverNode;
  private eightDReverbGain: GainNode;
  private spatialMerge: GainNode;

  // Crossfeed / Mono matrix
  private matrixSplitter: ChannelSplitterNode;
  private matrixMerger: ChannelMergerNode;
  private directLLGain: GainNode;
  private directRRGain: GainNode;
  private crossLRFilter: BiquadFilterNode;
  private crossRLFilter: BiquadFilterNode;
  private crossLRGain: GainNode;
  private crossRLGain: GainNode;
  private monoLRGain: GainNode;
  private monoRLGain: GainNode;

  // Stage 5: Loudness Booster & Peak Limiter
  private leveler: DynamicsCompressorNode;
  private loudnessMakeupGain: GainNode;
  private limiter: DynamicsCompressorNode;

  // Output & Metering
  private masterBus: GainNode;
  private analyser: AnalyserNode;
  private spectrumAnalyser: AnalyserNode;
  private meterSplitter: ChannelSplitterNode;
  private analyserL: AnalyserNode;
  private analyserR: AnalyserNode;

  private lastWarmKey = "";
  private lastRoomKey = "";
  private lastState: AudioFxState = DEFAULT_AUDIO_FX_STATE;
  private tempBypass = false;
  private disposed = false;

  // Per-App Audio Output Routing
  private currentSinkId = "";
  private bridgeDest: MediaStreamAudioDestinationNode | null = null;
  private bridgeAudio: HTMLAudioElement | null = null;
  private routedViaBridge = false;

  constructor() {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: "playback" });

    this.inputBus = this.ctx.createGain();
    this.bypassGain = this.ctx.createGain();
    this.bypassGain.gain.value = 0;

    this.fxWetBusGain = this.ctx.createGain();
    this.fxWetBusGain.gain.value = 1;

    // 1. Preamp + 10-band Peaking EQ (Q = 1.41)
    this.preampGain = this.ctx.createGain();
    this.preampGain.gain.value = 1;

    this.eqFilters = EQ_FREQUENCIES.map((freq) => {
      const filter = this.ctx.createBiquadFilter();
      filter.type = "peaking";
      filter.frequency.value = freq;
      filter.Q.value = EQ_OCTAVE_Q;
      filter.gain.value = 0;
      return filter;
    });

    // 2. Colour / Analog Saturation + 800 Hz Tilt Tone
    this.colourDryGain = this.ctx.createGain();
    this.colourDryGain.gain.value = 1;
    this.colourWetGain = this.ctx.createGain();
    this.colourWetGain.gain.value = 0;
    this.colourMerge = this.ctx.createGain();

    this.waveShaper = this.ctx.createWaveShaper();
    this.waveShaper.oversample = "2x";
    this.waveShaper.curve = makeSaturationCurve(0, "tape");

    this.tiltLowShelf = this.ctx.createBiquadFilter();
    this.tiltLowShelf.type = "lowshelf";
    this.tiltLowShelf.frequency.value = 800;
    this.tiltLowShelf.Q.value = 0.7;
    this.tiltLowShelf.gain.value = 0;

    this.tiltHighShelf = this.ctx.createBiquadFilter();
    this.tiltHighShelf.type = "highshelf";
    this.tiltHighShelf.frequency.value = 800;
    this.tiltHighShelf.Q.value = 0.7;
    this.tiltHighShelf.gain.value = 0;

    // 3. Space / Reverb (Pre-delay -> HPF LowCut -> Convolver -> LPF Damping)
    this.reverbDryGain = this.ctx.createGain();
    this.reverbDryGain.gain.value = 1;
    this.preDelayNode = this.ctx.createDelay(0.2);
    this.preDelayNode.delayTime.value = 0.014;
    this.reverbLowCut = this.ctx.createBiquadFilter();
    this.reverbLowCut.type = "highpass";
    this.reverbLowCut.frequency.value = 180;
    this.convolver = this.ctx.createConvolver();
    this.convolver.buffer = buildSpaceImpulseResponse(this.ctx, 0.45, 1.2);
    this.reverbDamping = this.ctx.createBiquadFilter();
    this.reverbDamping.type = "lowpass";
    this.reverbDamping.frequency.value = 7500;
    this.reverbWetGain = this.ctx.createGain();
    this.reverbWetGain.gain.value = 0;
    this.reverbMerge = this.ctx.createGain();

    // 4. Spatial / 8D + Rear-Head Shadow + 8D Ambience + BS2B Crossfeed / Mono
    this.panner = this.ctx.createStereoPanner();
    this.rearShadowFilter = this.ctx.createBiquadFilter();
    this.rearShadowFilter.type = "highshelf";
    this.rearShadowFilter.frequency.value = 3200;
    this.rearShadowFilter.gain.value = 0;

    this.lfoOsc = this.ctx.createOscillator();
    this.lfoOsc.type = "sine";
    this.lfoOsc.frequency.value = 0.15;
    this.lfoDepthGain = this.ctx.createGain();
    this.lfoDepthGain.gain.value = 0;
    this.rearShadowLfoGain = this.ctx.createGain();
    this.rearShadowLfoGain.gain.value = 0;

    this.lfoOsc.connect(this.lfoDepthGain);
    this.lfoDepthGain.connect(this.panner.pan);
    this.lfoOsc.connect(this.rearShadowLfoGain);
    this.rearShadowLfoGain.connect(this.rearShadowFilter.gain);
    this.lfoOsc.start();

    this.eightDConvolver = this.ctx.createConvolver();
    this.eightDConvolver.buffer = buildSpaceImpulseResponse(this.ctx, 0.55, 1.35);
    this.eightDReverbGain = this.ctx.createGain();
    this.eightDReverbGain.gain.value = 0;
    this.spatialMerge = this.ctx.createGain();

    // Matrix for BS2B Crossfeed & Mono fold-down
    this.matrixSplitter = this.ctx.createChannelSplitter(2);
    this.matrixMerger = this.ctx.createChannelMerger(2);
    this.directLLGain = this.ctx.createGain();
    this.directRRGain = this.ctx.createGain();
    this.directLLGain.gain.value = 1;
    this.directRRGain.gain.value = 1;

    this.crossLRFilter = this.ctx.createBiquadFilter();
    this.crossLRFilter.type = "lowpass";
    this.crossLRFilter.frequency.value = 700;
    this.crossRLFilter = this.ctx.createBiquadFilter();
    this.crossRLFilter.type = "lowpass";
    this.crossRLFilter.frequency.value = 700;
    this.crossLRGain = this.ctx.createGain();
    this.crossRLGain = this.ctx.createGain();
    this.crossLRGain.gain.value = 0;
    this.crossRLGain.gain.value = 0;

    this.monoLRGain = this.ctx.createGain();
    this.monoRLGain = this.ctx.createGain();
    this.monoLRGain.gain.value = 0;
    this.monoRLGain.gain.value = 0;

    // 5. Loudness Booster & Transparent Peak Limiter
    this.leveler = this.ctx.createDynamicsCompressor();
    this.leveler.threshold.value = 0;
    this.leveler.knee.value = 18;
    this.leveler.ratio.value = 1;
    this.leveler.attack.value = 0.015;
    this.leveler.release.value = 0.22;

    this.loudnessMakeupGain = this.ctx.createGain();
    this.loudnessMakeupGain.gain.value = 1;

    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -0.8;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.0015;
    this.limiter.release.value = 0.08;

    // 6. Master Bus + Analysers
    this.masterBus = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.82;

    this.spectrumAnalyser = this.ctx.createAnalyser();
    this.spectrumAnalyser.fftSize = 4096;
    this.spectrumAnalyser.minDecibels = -110;
    this.spectrumAnalyser.maxDecibels = 0;
    this.spectrumAnalyser.smoothingTimeConstant = 0.65;

    this.meterSplitter = this.ctx.createChannelSplitter(2);
    this.analyserL = this.ctx.createAnalyser();
    this.analyserL.fftSize = 1024;
    this.analyserR = this.ctx.createAnalyser();
    this.analyserR.fftSize = 1024;

    // Wire graph:
    // Bypass branch
    this.inputBus.connect(this.bypassGain);
    this.bypassGain.connect(this.masterBus);

    // FX branch: input -> fxWetBusGain -> preampGain -> EQ[0..9]
    this.inputBus.connect(this.fxWetBusGain);
    let node: AudioNode = this.fxWetBusGain;
    node.connect(this.preampGain);
    node = this.preampGain;
    for (const eq of this.eqFilters) {
      node.connect(eq);
      node = eq;
    }

    // Colour parallel wet/dry
    node.connect(this.colourDryGain);
    this.colourDryGain.connect(this.colourMerge);
    node.connect(this.waveShaper);
    this.waveShaper.connect(this.tiltLowShelf);
    this.tiltLowShelf.connect(this.tiltHighShelf);
    this.tiltHighShelf.connect(this.colourWetGain);
    this.colourWetGain.connect(this.colourMerge);

    // Space / Reverb parallel wet/dry
    this.colourMerge.connect(this.reverbDryGain);
    this.reverbDryGain.connect(this.reverbMerge);
    this.colourMerge.connect(this.preDelayNode);
    this.preDelayNode.connect(this.reverbLowCut);
    this.reverbLowCut.connect(this.convolver);
    this.convolver.connect(this.reverbDamping);
    this.reverbDamping.connect(this.reverbWetGain);
    this.reverbWetGain.connect(this.reverbMerge);

    // Spatial 8D + Rear-head shadow + 8D Ambience send
    this.reverbMerge.connect(this.rearShadowFilter);
    this.rearShadowFilter.connect(this.panner);
    this.panner.connect(this.spatialMerge);
    this.panner.connect(this.eightDConvolver);
    this.eightDConvolver.connect(this.eightDReverbGain);
    this.eightDReverbGain.connect(this.spatialMerge);

    // BS2B Crossfeed & Mono matrix
    this.spatialMerge.connect(this.matrixSplitter);
    this.matrixSplitter.connect(this.directLLGain, 0);
    this.directLLGain.connect(this.matrixMerger, 0, 0);
    this.matrixSplitter.connect(this.directRRGain, 1);
    this.directRRGain.connect(this.matrixMerger, 0, 1);

    this.matrixSplitter.connect(this.crossLRFilter, 0);
    this.crossLRFilter.connect(this.crossLRGain);
    this.crossLRGain.connect(this.matrixMerger, 0, 1);
    this.matrixSplitter.connect(this.crossRLFilter, 1);
    this.crossRLFilter.connect(this.crossRLGain);
    this.crossRLGain.connect(this.matrixMerger, 0, 0);

    this.matrixSplitter.connect(this.monoLRGain, 0);
    this.monoLRGain.connect(this.matrixMerger, 0, 1);
    this.matrixSplitter.connect(this.monoRLGain, 1);
    this.monoRLGain.connect(this.matrixMerger, 0, 0);

    // Dynamics -> Makeup -> Peak Limiter -> Master
    this.matrixMerger.connect(this.leveler);
    this.leveler.connect(this.loudnessMakeupGain);
    this.loudnessMakeupGain.connect(this.limiter);
    this.limiter.connect(this.masterBus);

    // Master -> Legacy Analyser -> High-res Spectrum Analyser -> Destination + L/R Splitter
    this.masterBus.connect(this.analyser);
    this.analyser.connect(this.spectrumAnalyser);
    this.spectrumAnalyser.connect(this.ctx.destination);

    this.spectrumAnalyser.connect(this.meterSplitter);
    this.meterSplitter.connect(this.analyserL, 0);
    this.meterSplitter.connect(this.analyserR, 1);
  }

  public attachDecks(audioA: HTMLAudioElement, audioB: HTMLAudioElement): void {
    for (const audio of [audioA, audioB]) {
      if (attachedElements.has(audio)) continue;
      try {
        const src = this.ctx.createMediaElementSource(audio);
        src.connect(this.inputBus);
        attachedElements.add(audio);
      } catch (err) {
        console.warn("[AudioFxEngine] Failed to attach media element source:", err);
      }
    }
  }

  public resumeIfNeeded(): void {
    if (this.disposed) return;
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  public getAnalyser(): AnalyserNode | null {
    return this.disposed ? null : this.analyser;
  }

  public getSpectrumAnalyser(): AnalyserNode | null {
    return this.disposed ? null : this.spectrumAnalyser;
  }

  public getChannelAnalysers(): { left: AnalyserNode; right: AnalyserNode } | null {
    if (this.disposed) return null;
    return { left: this.analyserL, right: this.analyserR };
  }

  public setTempBypass(bypass: boolean): void {
    if (this.disposed) return;
    this.tempBypass = bypass;
    const now = this.ctx.currentTime;
    const tau = 0.012;
    const activeBypass = this.tempBypass || this.lastState.bypass;
    this.bypassGain.gain.setTargetAtTime(activeBypass ? 1 : 0, now, tau);
    this.fxWetBusGain.gain.setTargetAtTime(activeBypass ? 0 : 1, now, tau);
  }

  public applyState(state: AudioFxState, evenOutVolume = false): void {
    if (this.disposed) return;
    this.lastState = state;

    const now = this.ctx.currentTime;
    const tau = 0.025;

    const activeBypass = this.tempBypass || state.bypass;
    if (activeBypass) {
      this.bypassGain.gain.setTargetAtTime(1, now, tau);
      this.fxWetBusGain.gain.setTargetAtTime(0, now, tau);
    } else {
      this.bypassGain.gain.setTargetAtTime(0, now, tau);
      this.fxWetBusGain.gain.setTargetAtTime(1, now, tau);
    }

    // 1. Preamp + 10-Band Peaking EQ
    const useAutoPreamp = state.eq.autoPreamp ?? true;
    const autoTrimDb = useAutoPreamp ? computeAutoPreampDb(state.eq.gains, state.eq.enabled) : 0;
    const manualPreampDb = state.eq.preampDb ?? 0;
    const totalPreampDb = Math.max(-18, Math.min(12, autoTrimDb + manualPreampDb));
    const preampLin = state.eq.enabled ? Math.pow(10, totalPreampDb / 20) : 1;
    this.preampGain.gain.setTargetAtTime(preampLin, now, tau);

    this.eqFilters.forEach((filter, idx) => {
      const targetGain = state.eq.enabled ? state.eq.gains[idx] ?? 0 : 0;
      filter.gain.setTargetAtTime(targetGain, now, tau);
    });

    // 2. Colour (Tape / Tube / Clip Saturation + 800 Hz Tilt Tone)
    const colourEnabled = state.colour.enabled;
    const warmAmount = colourEnabled ? Math.round(state.colour.warmth * 100) / 100 : 0;
    const colourMode: ColourMode = state.colour.mode ?? "tape";
    const colourTone = colourEnabled ? (state.colour.tone ?? 0) : 0;
    const colourMix = colourEnabled ? (state.colour.mix ?? 0.8) : 0;

    const warmKey = `${warmAmount}:${colourMode}`;
    if (warmKey !== this.lastWarmKey) {
      this.lastWarmKey = warmKey;
      this.waveShaper.curve = makeSaturationCurve(warmAmount, colourMode);
    }

    this.tiltLowShelf.gain.setTargetAtTime(-6 * colourTone, now, tau);
    this.tiltHighShelf.gain.setTargetAtTime(6 * colourTone, now, tau);
    this.colourDryGain.gain.setTargetAtTime(colourEnabled ? 1 - colourMix : 1, now, tau);
    this.colourWetGain.gain.setTargetAtTime(colourEnabled ? colourMix : 0, now, tau);

    // 3. Space / Reverb (space.h wet/dry law)
    if (state.reverb.enabled) {
      const preset = REVERB_PRESETS.find((p) => p.id === state.reverb.preset);
      const decaySec = preset?.decaySec ?? 0.9 + state.reverb.roomSize * 2.5;
      const roundedRoom = Math.round(state.reverb.roomSize * 20) / 20;
      const roundedDecay = Math.round(decaySec * 10) / 10;
      const roomKey = `${roundedRoom}:${roundedDecay}`;
      if (roomKey !== this.lastRoomKey) {
        this.lastRoomKey = roomKey;
        this.convolver.buffer = buildSpaceImpulseResponse(this.ctx, roundedRoom, roundedDecay);
      }

      const preDelaySec = Math.max(0, Math.min(0.15, (state.reverb.preDelayMs ?? preset?.preDelayMs ?? 14) / 1000));
      this.preDelayNode.delayTime.setTargetAtTime(preDelaySec, now, tau);
      this.reverbLowCut.frequency.setTargetAtTime(state.reverb.lowCutHz ?? preset?.lowCutHz ?? 180, now, tau);
      this.reverbDamping.frequency.setTargetAtTime(state.reverb.dampingHz ?? preset?.dampingHz ?? 7500, now, tau);

      const mix = Math.max(0, Math.min(0.85, state.reverb.wet));
      const dryGain = Math.min(1, 2 * (1 - mix));
      const wetGain = Math.min(1, 2 * mix);
      this.reverbDryGain.gain.setTargetAtTime(dryGain, now, tau);
      this.reverbWetGain.gain.setTargetAtTime(wetGain, now, tau);
    } else {
      this.reverbDryGain.gain.setTargetAtTime(1, now, tau);
      this.reverbWetGain.gain.setTargetAtTime(0, now, tau);
    }

    // 4. Spatial / 8D + Rear-Head Shadow + 8D Ambience + BS2B Crossfeed + Mono
    if (state.spatial8d.enabled) {
      this.lfoOsc.frequency.setTargetAtTime(state.spatial8d.speed, now, 0.05);
      this.lfoDepthGain.gain.setTargetAtTime(state.spatial8d.depth, now, 0.05);
      this.rearShadowLfoGain.gain.setTargetAtTime(-3.2 * state.spatial8d.depth, now, 0.05);
      this.eightDReverbGain.gain.setTargetAtTime(
        (state.spatial8d.reverbSend ?? 0.35) * 0.65,
        now,
        tau,
      );
    } else {
      this.lfoDepthGain.gain.setTargetAtTime(0, now, 0.05);
      this.rearShadowLfoGain.gain.setTargetAtTime(0, now, 0.05);
      this.eightDReverbGain.gain.setTargetAtTime(0, now, tau);
    }

    const useMono = Boolean(state.spatial8d.mono);
    const useCrossfeed = !useMono && Boolean(state.spatial8d.crossfeed);
    if (useMono) {
      this.directLLGain.gain.setTargetAtTime(0.5, now, tau);
      this.directRRGain.gain.setTargetAtTime(0.5, now, tau);
      this.monoLRGain.gain.setTargetAtTime(0.5, now, tau);
      this.monoRLGain.gain.setTargetAtTime(0.5, now, tau);
      this.crossLRGain.gain.setTargetAtTime(0, now, tau);
      this.crossRLGain.gain.setTargetAtTime(0, now, tau);
    } else if (useCrossfeed) {
      // BS2B 700 Hz / -4.5 dB crossfeed
      const feedGain = Math.pow(10, -4.5 / 20) * 0.55;
      const directGain = 1 - feedGain * 0.45;
      this.directLLGain.gain.setTargetAtTime(directGain, now, tau);
      this.directRRGain.gain.setTargetAtTime(directGain, now, tau);
      this.crossLRGain.gain.setTargetAtTime(feedGain, now, tau);
      this.crossRLGain.gain.setTargetAtTime(feedGain, now, tau);
      this.monoLRGain.gain.setTargetAtTime(0, now, tau);
      this.monoRLGain.gain.setTargetAtTime(0, now, tau);
    } else {
      this.directLLGain.gain.setTargetAtTime(1, now, tau);
      this.directRRGain.gain.setTargetAtTime(1, now, tau);
      this.crossLRGain.gain.setTargetAtTime(0, now, tau);
      this.crossRLGain.gain.setTargetAtTime(0, now, tau);
      this.monoLRGain.gain.setTargetAtTime(0, now, tau);
      this.monoRLGain.gain.setTargetAtTime(0, now, tau);
    }

    // 5. Loudness Booster & Peak Limiter (LoudnessAudioProcessor + PeakLimiter)
    const effLeveling = state.dynamics.enabled
      ? state.dynamics.leveling
      : evenOutVolume
        ? 0.4
        : 0;
    if (effLeveling > 0.01) {
      const thresholdDb = -10 - 24 * effLeveling;
      const ratio = 1 + 3 * effLeveling;
      const slope = 1 - 1 / ratio;
      const makeupDb = Math.min(9, -thresholdDb * slope * 0.48);
      this.leveler.threshold.setTargetAtTime(thresholdDb, now, tau);
      this.leveler.ratio.setTargetAtTime(ratio, now, tau);
      this.leveler.knee.setTargetAtTime(16, now, tau);
      this.loudnessMakeupGain.gain.setTargetAtTime(Math.pow(10, makeupDb / 20), now, tau);
    } else {
      this.leveler.threshold.setTargetAtTime(0, now, tau);
      this.leveler.ratio.setTargetAtTime(1, now, tau);
      this.loudnessMakeupGain.gain.setTargetAtTime(1, now, tau);
    }

    const useLimiter = state.dynamics.limiter;
    this.limiter.threshold.setTargetAtTime(useLimiter ? -0.8 : 0, now, tau);
    this.limiter.ratio.setTargetAtTime(useLimiter ? 20 : 1, now, tau);
    this.limiter.knee.setTargetAtTime(0, now, tau);
  }

  private teardownBridge(): void {
    if (!this.routedViaBridge) return;
    this.routedViaBridge = false;
    try {
      if (this.bridgeDest) {
        this.spectrumAnalyser.disconnect(this.bridgeDest);
      }
    } catch {}
    try {
      this.spectrumAnalyser.connect(this.ctx.destination);
    } catch {}
    if (this.bridgeAudio) {
      try {
        this.bridgeAudio.pause();
        this.bridgeAudio.srcObject = null;
      } catch {}
      this.bridgeAudio = null;
    }
    this.bridgeDest = null;
  }

  private async routeViaBridge(deviceId: string): Promise<void> {
    if (!this.bridgeDest) {
      this.bridgeDest = this.ctx.createMediaStreamDestination();
    }
    if (!this.routedViaBridge) {
      try {
        this.spectrumAnalyser.disconnect(this.ctx.destination);
      } catch {}
      this.spectrumAnalyser.connect(this.bridgeDest);
      this.routedViaBridge = true;
    }
    if (!this.bridgeAudio) {
      const el = new Audio();
      el.autoplay = true;
      el.srcObject = this.bridgeDest.stream;
      this.bridgeAudio = el;
    }
    await (this.bridgeAudio as any).setSinkId(deviceId);
    await this.bridgeAudio.play().catch(() => {});
  }

  public async setSinkId(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    if (this.disposed) {
      return { ok: false, error: "Engine disposed" };
    }
    const targetId = (deviceId || "").trim();

    // Return to System Default ("")
    if (!targetId) {
      this.teardownBridge();
      if ("setSinkId" in AudioContext.prototype && typeof (this.ctx as any).setSinkId === "function") {
        try {
          await (this.ctx as any).setSinkId("");
        } catch {}
      }
      this.currentSinkId = "";
      return { ok: true };
    }

    let lastErr: any = null;
    const hasCtxSetSink =
      "setSinkId" in AudioContext.prototype && typeof (this.ctx as any).setSinkId === "function";

    if (hasCtxSetSink) {
      this.teardownBridge();
      try {
        await (this.ctx as any).setSinkId(targetId);
        this.currentSinkId = targetId;
        return { ok: true };
      } catch (err: any) {
        lastErr = err;
        // Work around Chromium post-permission cache bug on NotFoundError
        if (err?.name === "NotFoundError" && navigator.mediaDevices?.enumerateDevices) {
          try {
            await navigator.mediaDevices.enumerateDevices();
            await new Promise((r) => setTimeout(r, 80));
            await (this.ctx as any).setSinkId(targetId);
            this.currentSinkId = targetId;
            return { ok: true };
          } catch (retryErr: any) {
            lastErr = retryErr;
          }
        }
      }
    }

    // Fallback via MediaStreamAudioDestinationNode -> HTMLAudioElement.setSinkId
    if (typeof (HTMLMediaElement.prototype as any).setSinkId === "function") {
      try {
        await this.routeViaBridge(targetId);
        this.currentSinkId = targetId;
        return { ok: true };
      } catch (bridgeErr: any) {
        this.teardownBridge();
        lastErr = bridgeErr;
      }
    }

    return {
      ok: false,
      error: lastErr?.message || String(lastErr || "Không hỗ trợ chuyển thiết bị phát"),
    };
  }

  public getSinkId(): string {
    return this.currentSinkId;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownBridge();
    try {
      this.lfoOsc.stop();
    } catch {}
    try {
      this.ctx.close();
    } catch {}
  }
}
