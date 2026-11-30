// src/renderer/context/PlayerContext.tsx

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from "react";
import Hls from "hls.js";
import {
  isValidTrackId,
  type Song,
  type LyricsData,
  type RepeatMode,
  type StreamInfo,
  type DiscordRpcStatus,
  type DownloadedTrack,
  type DownloadProgressEvent,
  type PlaylistTransition,
  type FloatingLyricsWindowState,
} from "../types.ts";
import { extractDominantColor, DEFAULT_COLOR, type ExtractedColor } from "../utils/colorExtractor.ts";
import { findAutoplayRecommendation } from "../utils/smartAutoplay.ts";
import { getPreferredThumbnailUrl, syncLocalCoverCache } from "../components/TrackThumbnail.tsx";
import {
  AudioFxEngine,
  DEFAULT_AUDIO_FX_STATE,
  EQ_PRESETS,
  readAudioFxState,
  saveAudioFxState,
  sanitizeAudioFxState,
  type AudioFxState,
} from "../audio/audioFxEngine.ts";
import {
  evaluateTransitionGains,
  normalizeTransitionCurve,
  type TransitionCurve,
} from "../audio/transitionCurves.ts";
import {
  normalizeLyricsFontFamily,
  type LyricsFontFamily,
} from "../utils/lyricsTypography.ts";
import {
  classifyAudioOutputKind,
  enumerateAudioOutputs,
  matchSavedOutputDevice,
  readSavedOutputDevice,
  saveOutputDevice,
  type AudioOutputDevice,
  type AudioOutputKind,
  type AudioOutputPermissionError,
} from "../audio/audioOutput.ts";

export type DeckId = "A" | "B";

export interface YouTubeAuthToast {
  reason: "bot" | "rate_limit";
  message: string;
}

function extractErrorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err && typeof (err as any).message === "string") {
    return (err as any).message;
  }
  return String(err ?? "");
}

function classifyYouTubeBlockError(err: unknown): {
  blocked: boolean;
  is429: boolean;
  isLoginRequired: boolean;
} {
  const lower = extractErrorText(err).toLowerCase();
  const is429 =
    lower.includes("429") ||
    lower.includes("too many requests") ||
    lower.includes("giới hạn tần suất");
  const isLoginRequired =
    lower.includes("login_required") ||
    lower.includes("not a bot") ||
    lower.includes("sign in to confirm");
  return {
    blocked: is429 || isLoginRequired,
    is429,
    isLoginRequired,
  };
}

export interface AppSettings {
  saveLastState: boolean;
  pauseWhenMuted: boolean;
  keepShuffleOn: boolean;
  dontSkipOnFailure: boolean;
  evenOutVolume: boolean;
  streamQuality: "HIGH" | "MEDIUM" | "LOW";
  ambientBackground: boolean;
  typewriterLyrics: boolean;
  crossfadeEnabled: boolean;
  crossfadeDuration: number;
  crossfadeCurve: TransitionCurve;
  autoplayEnabled: boolean;
  discordRpcEnabled: boolean;
  visualizerEnabled: boolean;
  lyricsFontFamily: LyricsFontFamily;
  lyricsFontSize: number;
  lyricsInactiveOpacity: number;
  lyricsActiveGlow: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  saveLastState: true,
  pauseWhenMuted: false,
  keepShuffleOn: true,
  dontSkipOnFailure: false,
  evenOutVolume: false,
  streamQuality: "HIGH",
  ambientBackground: true,
  typewriterLyrics: true,
  crossfadeEnabled: true,
  crossfadeDuration: 6,
  crossfadeCurve: "equal-power",
  autoplayEnabled: true,
  discordRpcEnabled: true,
  visualizerEnabled: true,
  lyricsFontFamily: "sans",
  lyricsFontSize: 20,
  lyricsInactiveOpacity: 0.35,
  lyricsActiveGlow: true,
};

const SETTINGS_STORAGE_KEY = "tay_music_settings";
const PRELOAD_LEAD_SECONDS = 15;

function clampCrossfadeDuration(val: unknown, fallback = DEFAULT_APP_SETTINGS.crossfadeDuration): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(12, Math.round(num)));
}

function clampLyricsFontSize(val: unknown, fallback = DEFAULT_APP_SETTINGS.lyricsFontSize): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(16, Math.min(34, Math.round(num)));
}

function clampLyricsInactiveOpacity(
  val: unknown,
  fallback = DEFAULT_APP_SETTINGS.lyricsInactiveOpacity
): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0.15, Math.min(0.65, Math.round(num * 100) / 100));
}

const LONG_TRACK_LYRICS_SKIP_SEC = 20 * 60;

function getTrackDurationSec(song: Song): number {
  if (typeof song.duration === "number" && Number.isFinite(song.duration) && song.duration > 0) {
    return song.duration;
  }
  const text = song.durationText?.trim();
  if (!text) return 0;
  const parts = text.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function readAppSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_APP_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      crossfadeDuration: clampCrossfadeDuration(parsed?.crossfadeDuration),
      crossfadeCurve: normalizeTransitionCurve(parsed?.crossfadeCurve),
      lyricsFontFamily: normalizeLyricsFontFamily(parsed?.lyricsFontFamily),
      lyricsFontSize: clampLyricsFontSize(parsed?.lyricsFontSize),
      lyricsInactiveOpacity: clampLyricsInactiveOpacity(parsed?.lyricsInactiveOpacity),
      visualizerEnabled:
        parsed?.visualizerEnabled === undefined
          ? DEFAULT_APP_SETTINGS.visualizerEnabled
          : Boolean(parsed.visualizerEnabled),
      lyricsActiveGlow:
        parsed?.lyricsActiveGlow === undefined
          ? DEFAULT_APP_SETTINGS.lyricsActiveGlow
          : Boolean(parsed.lyricsActiveGlow),
    };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function buildStreamInfo(playback: any): StreamInfo | null {
  if (!playback?.format) return null;
  if (playback.streamClient === "LOCAL" || playback.format?.isLocal) {
    const mime = String(playback.format.mimeType || "").toLowerCase();
    const extLabel = mime.includes("flac")
      ? "FLAC"
      : mime.includes("wav")
        ? "WAV"
        : mime.includes("ogg") || mime.includes("opus")
          ? "OGG"
          : mime.includes("mpeg")
            ? "MP3"
            : mime.includes("webm")
              ? "OPUS"
              : "M4A";
    return {
      bitrate: playback.format.bitrate ? Math.round(playback.format.bitrate / 1000) : 320,
      mimeType: mime,
      client: "LOCAL",
      codec: extLabel,
      badgeText: `OFFLINE • ${extLabel}`,
    };
  }
  const mime = playback.format.mimeType || "";
  const isSc = playback.streamClient === "SOUNDCLOUD";
  const codec = isSc
    ? mime.includes("mpeg")
      ? "SC-MP3"
      : mime.includes("mp4")
        ? "SC-AAC"
        : "SC"
    : mime.includes("opus")
      ? "OPUS"
      : mime.includes("mp4a")
        ? "AAC"
        : "AUDIO";
  const kbps = playback.format.bitrate ? Math.round(playback.format.bitrate / 1000) : 160;
  return {
    bitrate: kbps,
    mimeType: mime,
    client: playback.streamClient || "VISIONOS",
    codec,
    badgeText: `${codec} ${kbps}KBPS`,
  };
}

function resolveNextQueueTarget(
  fromIndex: number,
  curQueue: Song[],
  curRepeat: RepeatMode,
  curShuffle: boolean,
  offlineDownloadedIds?: Set<string> | null
): { song: Song; nextIndex: number } | null {
  if (curRepeat === "one" || curQueue.length === 0) return null;

  const isPlayable = (s: Song) => {
    if (!offlineDownloadedIds) return true;
    const vid = (s.videoId || s.id || "").trim();
    return vid.startsWith("local:") || offlineDownloadedIds.has(vid);
  };

  if (curShuffle) {
    const indices: number[] = [];
    for (let i = 0; i < curQueue.length; i++) {
      if (isPlayable(curQueue[i])) indices.push(i);
    }
    if (indices.length === 0) return null;
    if (indices.length === 1) {
      const onlyIdx = indices[0];
      if (onlyIdx === fromIndex && curRepeat !== "all") return null;
      return { song: curQueue[onlyIdx], nextIndex: onlyIdx };
    }
    const others = indices.filter((i) => i !== fromIndex);
    const pool = others.length > 0 ? others : indices;
    const nextIdx = pool[Math.floor(Math.random() * pool.length)];
    return { song: curQueue[nextIdx], nextIndex: nextIdx };
  }

  for (let i = fromIndex + 1; i < curQueue.length; i++) {
    if (isPlayable(curQueue[i])) {
      return { song: curQueue[i], nextIndex: i };
    }
  }

  if (curRepeat === "all") {
    for (let i = 0; i <= fromIndex && i < curQueue.length; i++) {
      if (isPlayable(curQueue[i])) {
        return { song: curQueue[i], nextIndex: i };
      }
    }
  }

  return null;
}

interface DeckSlot {
  id: DeckId;
  audio: HTMLAudioElement;
  hls: Hls | null;
}

interface TransitionPlan {
  isCustom: boolean;
  fadeOutBeforeEndSec: number;
  entryOffsetSec: number;
  overlapSec: number;
  curve: TransitionCurve;
}

interface PreloadedTrack {
  gen: number;
  forSongId: string;
  song: Song;
  nextIndex: number;
  streamInfo: StreamInfo | null;
  standbyDeckId: DeckId;
  status: "loading" | "ready" | "error";
  lyricsPromise: Promise<LyricsData | null>;
  plan: TransitionPlan | null;
}

interface CrossfadeRuntime {
  active: boolean;
  outgoingDeckId: DeckId;
  incomingDeckId: DeckId;
  rafId: number | null;
  durationMs: number;
  elapsedMs: number;
  lastFrameMs: number | null;
  paused: boolean;
  curve: TransitionCurve;
  preload: PreloadedTrack | null;
}

export type RightDrawerTab = "lyrics" | "queue" | null;
export type FullscreenTab = "lyrics" | "queue";

interface PlayerContextType {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  activeDeck: DeckId;
  isCrossfading: boolean;
  currentSong: Song | null;
  isPlaying: boolean;
  duration: number;
  volume: number;
  isMuted: boolean;
  queue: Song[];
  queueIndex: number;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  isLiked: boolean;
  isLoadingStream: boolean;
  isFetchingAutoplay: boolean;
  lyricsData: LyricsData | null;
  isLyricsOpen: boolean;
  isQueueOpen: boolean;
  rightDrawerTab: RightDrawerTab;
  isFullscreenPlayerOpen: boolean;
  fullscreenTab: FullscreenTab;
  settings: AppSettings;
  error: string | null;
  youtubeAuthToast: YouTubeAuthToast | null;
  infoToast: string | null;
  isOnline: boolean;
  downloadedMap: Record<string, DownloadedTrack>;
  downloadProgressMap: Record<string, DownloadProgressEvent>;
  discordStatus: DiscordRpcStatus;
  accentColor: ExtractedColor;
  streamInfo: StreamInfo | null;
  resumeData: { song: Song; currentTime: number; duration: number; timestamp: number } | null;
  quickSwitchTarget: { song: Song; playlistId?: string | null } | null;
  lastSwitchedVersion: { oldId: string; newSong: Song; playlistId?: string | null; ts: number } | null;
  activePlaylistId: string | null;
  audioFx: AudioFxState;
  floatingLyricsState: FloatingLyricsWindowState;
  outputDevices: AudioOutputDevice[];
  defaultOutputLabel: string | null;
  selectedOutputDeviceId: string;
  selectedOutputDeviceLabel: string;
  selectedOutputDeviceKind: AudioOutputKind;
  outputPermissionError: AudioOutputPermissionError;
  isRefreshingOutputs: boolean;

  getCurrentTime: () => number;
  setOutputDevice: (
    deviceId: string,
    label?: string,
    options?: { silent?: boolean }
  ) => Promise<boolean>;
  refreshOutputDevices: (unlockWithMic?: boolean) => Promise<void>;
  getAnalyserNode: () => AnalyserNode | null;
  getSpectrumAnalyser: () => AnalyserNode | null;
  getChannelAnalysers: () => { left: AnalyserNode; right: AnalyserNode } | null;
  setTempAudioBypass: (bypass: boolean) => void;
  updateAudioFx: (patch: Partial<AudioFxState> | AudioFxState) => void;
  applyEqPreset: (presetId: string) => void;
  resetAudioFx: () => void;
  toggleFloatingLyrics: (forceVisible?: boolean) => Promise<void>;
  setFloatingLyricsLock: (locked: boolean) => Promise<void>;
  previewPlaylistTransition: (
    playlistId: string,
    fromSong: Song,
    toSong: Song,
    draft: PlaylistTransition,
    playlistSongs?: Song[]
  ) => Promise<void>;
  playSong: (song: Song, newQueue?: Song[], sourcePlaylistId?: string | null) => Promise<void>;
  resumePlayback: () => Promise<void>;
  togglePlay: () => void;
  nextSong: () => void;
  prevSong: () => void;
  seek: (timeSec: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleRepeat: () => void;
  toggleShuffle: () => void;
  toggleLikeCurrent: () => Promise<void>;
  setIsLyricsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setIsQueueOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setRightDrawerTab: (tab: RightDrawerTab | ((prev: RightDrawerTab) => RightDrawerTab)) => void;
  toggleRightDrawer: (tab: "lyrics" | "queue") => void;
  setIsFullscreenPlayerOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setFullscreenTab: (tab: FullscreenTab) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  addToQueue: (song: Song) => void;
  setActivePlaylistId: (playlistId: string | null) => void;
  openQuickSwitch: (song: Song, playlistId?: string | null) => void;
  closeQuickSwitch: () => void;
  dismissYoutubeAuthToast: () => void;
  resetBotCircuitBreaker: () => void;
  showInfoToast: (msg: string) => void;
  dismissInfoToast: () => void;
  refreshDownloadedTracks: () => Promise<void>;
  downloadTrack: (song: Song) => Promise<void>;
  cancelDownload: (videoId: string) => Promise<void>;
  deleteDownloadedTrack: (videoId: string) => Promise<void>;
  selectLyrics: (next: LyricsData) => Promise<void>;
  replaceSongVersion: (
    oldSongId: string,
    newSong: Song,
    playlistId?: string | null,
    autoPlay?: boolean
  ) => Promise<void>;
}

const PlayerContext = createContext<PlayerContextType | null>(null);

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const decksRef = useRef<{ A: DeckSlot; B: DeckSlot } | null>(null);
  const activeDeckRef = useRef<DeckId>("A");
  const [activeDeck, setActiveDeck] = useState<DeckId>("A");
  const [isCrossfading, setIsCrossfading] = useState<boolean>(false);

  const [currentSong, setCurrentSong] = useState<Song | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [duration, setDuration] = useState<number>(0);
  const [volume, setVolumeState] = useState<number>(0.8);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [queue, setQueue] = useState<Song[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [isShuffle, setIsShuffle] = useState<boolean>(false);
  const [isLiked, setIsLiked] = useState<boolean>(false);
  const [isLoadingStream, setIsLoadingStream] = useState<boolean>(false);
  const [isFetchingAutoplay, setIsFetchingAutoplay] = useState<boolean>(false);
  const [lyricsData, setLyricsData] = useState<LyricsData | null>(null);
  const [rightDrawerTab, setRightDrawerTab] = useState<RightDrawerTab>(null);
  const [isFullscreenPlayerOpen, setIsFullscreenPlayerOpen] = useState<boolean>(false);
  const [fullscreenTab, setFullscreenTab] = useState<FullscreenTab>("lyrics");
  const [settings, setSettings] = useState<AppSettings>(() => readAppSettings());
  const isLyricsOpen = rightDrawerTab === "lyrics";
  const isQueueOpen = rightDrawerTab === "queue";

  const toggleRightDrawer = useCallback((tab: "lyrics" | "queue") => {
    setRightDrawerTab((prev) => (prev === tab ? null : tab));
  }, []);

  const setIsLyricsOpen = useCallback(
    (open: boolean | ((prev: boolean) => boolean)) => {
      setRightDrawerTab((prev) => {
        const nextVal = typeof open === "function" ? open(prev === "lyrics") : open;
        return nextVal ? "lyrics" : prev === "lyrics" ? null : prev;
      });
    },
    []
  );

  const setIsQueueOpen = useCallback(
    (open: boolean | ((prev: boolean) => boolean)) => {
      setRightDrawerTab((prev) => {
        const nextVal = typeof open === "function" ? open(prev === "queue") : open;
        return nextVal ? "queue" : prev === "queue" ? null : prev;
      });
    },
    []
  );

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const merged: AppSettings = {
        ...prev,
        ...patch,
      };
      if (patch.crossfadeDuration !== undefined) {
        merged.crossfadeDuration = clampCrossfadeDuration(patch.crossfadeDuration, prev.crossfadeDuration);
      }
      if (patch.crossfadeCurve !== undefined) {
        merged.crossfadeCurve = normalizeTransitionCurve(patch.crossfadeCurve);
      }
      if (patch.lyricsFontFamily !== undefined) {
        merged.lyricsFontFamily = normalizeLyricsFontFamily(patch.lyricsFontFamily);
      }
      if (patch.lyricsFontSize !== undefined) {
        merged.lyricsFontSize = clampLyricsFontSize(patch.lyricsFontSize, prev.lyricsFontSize);
      }
      if (patch.lyricsInactiveOpacity !== undefined) {
        merged.lyricsInactiveOpacity = clampLyricsInactiveOpacity(
          patch.lyricsInactiveOpacity,
          prev.lyricsInactiveOpacity
        );
      }
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
      } catch {}
      return merged;
    });
  }, []);

  const [error, setError] = useState<string | null>(null);
  const [youtubeAuthToast, setYoutubeAuthToast] = useState<YouTubeAuthToast | null>(null);
  const [infoToast, setInfoToast] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [downloadedMap, setDownloadedMap] = useState<Record<string, DownloadedTrack>>({});
  const [downloadProgressMap, setDownloadProgressMap] = useState<Record<string, DownloadProgressEvent>>({});
  const [discordStatus, setDiscordStatus] = useState<DiscordRpcStatus>({
    connected: false,
    configured: false,
  });
  const [accentColor, setAccentColor] = useState<ExtractedColor>(DEFAULT_COLOR);
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>({
    bitrate: 160,
    codec: "OPUS",
    client: "VISIONOS",
    badgeText: "OPUS 160KBPS",
  });
  const [resumeData, setResumeData] = useState<{
    song: Song;
    currentTime: number;
    duration: number;
    timestamp: number;
  } | null>(null);
  const [quickSwitchTarget, setQuickSwitchTarget] = useState<{
    song: Song;
    playlistId?: string | null;
  } | null>(null);
  const [lastSwitchedVersion, setLastSwitchedVersion] = useState<{
    oldId: string;
    newSong: Song;
    playlistId?: string | null;
    ts: number;
  } | null>(null);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [audioFx, setAudioFx] = useState<AudioFxState>(() => readAudioFxState());
  const [floatingLyricsState, setFloatingLyricsState] = useState<FloatingLyricsWindowState>({
    visible: false,
    locked: false,
  });

  // Load saved resume progress on launch (respecting settings.saveLastState)
  useEffect(() => {
    if (!settings.saveLastState) return;
    try {
      const raw = localStorage.getItem("tay_music_resume");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.song?.id) {
          setResumeData(parsed);
        }
      }
    } catch {}
  }, [settings.saveLastState]);

  // Dynamic dominant color extraction from current song thumbnail (always prefer i.ytimg.com CDN)
  useEffect(() => {
    const preferredThumb = currentSong
      ? getPreferredThumbnailUrl(currentSong.thumbnail, currentSong.videoId || currentSong.id)
      : null;
    if (preferredThumb) {
      extractDominantColor(preferredThumb).then((color) => {
        setAccentColor(color);
        document.documentElement.style.setProperty("--dynamic-accent", color.hex);
        document.documentElement.style.setProperty("--dynamic-accent-rgb", color.rgbString);
        document.documentElement.style.setProperty("--dynamic-glow", `rgba(${color.rgbString}, 0.35)`);
        document.documentElement.style.setProperty("--dynamic-bg", `rgba(${color.rgbString}, 0.08)`);
      });
    } else {
      setAccentColor(DEFAULT_COLOR);
      document.documentElement.style.setProperty("--dynamic-accent", DEFAULT_COLOR.hex);
      document.documentElement.style.setProperty("--dynamic-accent-rgb", DEFAULT_COLOR.rgbString);
      document.documentElement.style.setProperty("--dynamic-glow", `rgba(${DEFAULT_COLOR.rgbString}, 0.35)`);
      document.documentElement.style.setProperty("--dynamic-bg", `rgba(${DEFAULT_COLOR.rgbString}, 0.08)`);
    }
  }, [currentSong?.id, currentSong?.videoId, currentSong?.thumbnail]);

  // Playback timer & state refs
  const playedSecondsRef = useRef<number>(0);
  const lastRecordedSongIdRef = useRef<string | null>(null);
  const lastSavedResumeSecRef = useRef<number>(-1);

  const queueRef = useRef<Song[]>([]);
  const queueIndexRef = useRef<number>(-1);
  const repeatModeRef = useRef<RepeatMode>("off");
  const isShuffleRef = useRef<boolean>(false);
  const currentSongRef = useRef<Song | null>(null);
  const isPlayingRef = useRef<boolean>(false);
  const durationRef = useRef<number>(0);
  const activePlaylistIdRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(settings);
  const volumeRef = useRef<number>(volume);
  const isMutedRef = useRef<boolean>(isMuted);
  const pausedByMuteRef = useRef<boolean>(false);
  const consecutiveFailuresRef = useRef<number>(0);
  const botOrRateLimitStreakRef = useRef<number>(0);
  const botCircuitBrokenRef = useRef<boolean>(false);
  const discordSyncTimerRef = useRef<number | null>(null);
  const discordSeekTimerRef = useRef<number | null>(null);
  const isOnlineRef = useRef<boolean>(isOnline);
  const downloadedMapRef = useRef<Record<string, DownloadedTrack>>(downloadedMap);
  const infoToastTimerRef = useRef<number | null>(null);
  const ffmpegToastShownRef = useRef<boolean>(false);

  const loadGenRef = useRef<number>(0);
  const preloadGenRef = useRef<number>(0);
  const preloadRef = useRef<PreloadedTrack | null>(null);
  const playedHistoryIdsRef = useRef<Set<string>>(new Set());
  const activePlaylistNameRef = useRef<string | null>(null);
  const autoplayGenRef = useRef<number>(0);
  const autoplayRequestForSongIdRef = useRef<string | null>(null);
  const crossfadeRef = useRef<CrossfadeRuntime>({
    active: false,
    outgoingDeckId: "A",
    incomingDeckId: "B",
    rafId: null,
    durationMs: 6000,
    elapsedMs: 0,
    lastFrameMs: null,
    paused: false,
    curve: "equal-power",
    preload: null,
  });

  const fxEngineRef = useRef<AudioFxEngine | null>(null);
  const audioFxRef = useRef<AudioFxState>(audioFx);
  const playlistTransitionsRef = useRef<Map<string, PlaylistTransition>>(new Map());
  const previewTransitionRef = useRef<PlaylistTransition | null>(null);
  const startingPreviewRef = useRef<boolean>(false);
  const lastFloatingSyncKeyRef = useRef<string>("");

  const initialSavedOutput = useMemo(() => readSavedOutputDevice(), []);
  const [outputDevices, setOutputDevices] = useState<AudioOutputDevice[]>([]);
  const [defaultOutputLabel, setDefaultOutputLabel] = useState<string | null>(null);
  const [selectedOutputDeviceId, setSelectedOutputDeviceId] = useState<string>(initialSavedOutput.deviceId);
  const [selectedOutputDeviceLabel, setSelectedOutputDeviceLabel] = useState<string>(initialSavedOutput.label);
  const [outputPermissionError, setOutputPermissionError] = useState<AudioOutputPermissionError>(null);
  const [isRefreshingOutputs, setIsRefreshingOutputs] = useState<boolean>(false);

  const selectedOutputIdRef = useRef<string>(initialSavedOutput.deviceId);
  const selectedOutputLabelRef = useRef<string>(initialSavedOutput.label);

  const selectedOutputDeviceKind: AudioOutputKind = useMemo(() => {
    if (!selectedOutputDeviceId) return "default";
    const found = outputDevices.find((d) => d.deviceId === selectedOutputDeviceId);
    return found?.kind ?? classifyAudioOutputKind(selectedOutputDeviceLabel, false);
  }, [selectedOutputDeviceId, selectedOutputDeviceLabel, outputDevices]);

  const updateAudioFx = useCallback((patch: Partial<AudioFxState> | AudioFxState) => {
    setAudioFx((prev) => {
      const next = sanitizeAudioFxState({ ...prev, ...patch });
      audioFxRef.current = next;
      saveAudioFxState(next);
      return next;
    });
  }, []);

  const applyEqPreset = useCallback((presetId: string) => {
    const preset = EQ_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setAudioFx((prev) => {
      const next = sanitizeAudioFxState({
        ...prev,
        eq: { ...prev.eq, enabled: true, preset: preset.id, gains: [...preset.gains] },
      });
      audioFxRef.current = next;
      saveAudioFxState(next);
      return next;
    });
  }, []);

  const resetAudioFx = useCallback(() => {
    const next = sanitizeAudioFxState(DEFAULT_AUDIO_FX_STATE);
    audioFxRef.current = next;
    saveAudioFxState(next);
    setAudioFx(next);
  }, []);

  const getAnalyserNode = useCallback(() => {
    return fxEngineRef.current?.getAnalyser() ?? null;
  }, []);

  const getSpectrumAnalyser = useCallback(() => {
    return fxEngineRef.current?.getSpectrumAnalyser() ?? null;
  }, []);

  const getChannelAnalysers = useCallback(() => {
    return fxEngineRef.current?.getChannelAnalysers() ?? null;
  }, []);

  const setTempAudioBypass = useCallback((bypass: boolean) => {
    fxEngineRef.current?.setTempBypass(bypass);
  }, []);

  // Keep Web Audio FX bus synchronized with FX settings & loudness toggle
  useEffect(() => {
    audioFxRef.current = audioFx;
    fxEngineRef.current?.applyState(audioFx, settings.evenOutVolume);
  }, [audioFx, settings.evenOutVolume]);

  // Load saved per-pair transitions whenever active playlist changes
  const reloadPlaylistTransitions = useCallback(async (plId: string | null) => {
    if (!plId || !window.mochyApi?.getPlaylistTransitions) {
      playlistTransitionsRef.current = new Map();
      return;
    }
    try {
      const list = await window.mochyApi.getPlaylistTransitions(plId);
      const map = new Map<string, PlaylistTransition>();
      for (const item of list || []) {
        map.set(`${item.fromTrackId}::${item.toTrackId}`, item);
      }
      playlistTransitionsRef.current = map;
    } catch {
      playlistTransitionsRef.current = new Map();
    }
  }, []);

  useEffect(() => {
    void reloadPlaylistTransitions(activePlaylistId);
    const onTransitionsChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ playlistId?: string }>).detail;
      if (!detail?.playlistId || detail.playlistId === activePlaylistIdRef.current) {
        void reloadPlaylistTransitions(activePlaylistIdRef.current);
      }
    };
    window.addEventListener("tay-transitions-changed", onTransitionsChanged);
    return () => window.removeEventListener("tay-transitions-changed", onTransitionsChanged);
  }, [activePlaylistId, reloadPlaylistTransitions]);

  const resolveTransitionPlan = useCallback(
    (fromSongId: string, toSongId: string | null): TransitionPlan | null => {
      if (!fromSongId) return null;

      if (toSongId) {
        const preview = previewTransitionRef.current;
        if (
          preview &&
          preview.fromTrackId === fromSongId &&
          preview.toTrackId === toSongId
        ) {
          return {
            isCustom: true,
            fadeOutBeforeEndSec: preview.fadeOutBeforeEndSec,
            entryOffsetSec: preview.entryOffsetSec,
            overlapSec: preview.overlapSec,
            curve: normalizeTransitionCurve(preview.curve),
          };
        }

        const custom = playlistTransitionsRef.current.get(`${fromSongId}::${toSongId}`);
        if (custom) {
          return {
            isCustom: true,
            fadeOutBeforeEndSec: custom.fadeOutBeforeEndSec,
            entryOffsetSec: custom.entryOffsetSec,
            overlapSec: custom.overlapSec,
            curve: normalizeTransitionCurve(custom.curve),
          };
        }
      }

      const s = settingsRef.current;
      if (!s.crossfadeEnabled) return null;
      const cfSec = clampCrossfadeDuration(s.crossfadeDuration, 0);
      if (cfSec <= 0) return null;
      return {
        isCustom: false,
        fadeOutBeforeEndSec: cfSec,
        entryOffsetSec: 0,
        overlapSec: cfSec,
        curve: normalizeTransitionCurve(s.crossfadeCurve),
      };
    },
    []
  );

  const getMasterGain = useCallback(() => {
    if (isMutedRef.current) return 0;
    return Math.max(
      0,
      Math.min(1, volumeRef.current * (settingsRef.current.evenOutVolume ? 0.88 : 1))
    );
  }, []);

  const getEffectiveCrossfadeSec = useCallback(() => {
    const s = settingsRef.current;
    if (!s.crossfadeEnabled) return 0;
    return clampCrossfadeDuration(s.crossfadeDuration, 0);
  }, []);

  const resetDeck = useCallback((deck: DeckSlot) => {
    deck.audio.pause();
    deck.audio.currentTime = 0;
    deck.audio.volume = 0;
    if (deck.hls) {
      deck.hls.destroy();
      deck.hls = null;
    }
    if (deck.audio.hasAttribute("src") || deck.audio.src) {
      deck.audio.removeAttribute("src");
      deck.audio.load();
    }
  }, []);

  const attachStreamToDeck = useCallback(
    async (
      deck: DeckSlot,
      streamUrl: string,
      isHls: boolean,
      targetVolume: number,
      autoPlay: boolean,
      isStale?: () => boolean
    ) => {
      if (deck.hls) {
        deck.hls.destroy();
        deck.hls = null;
      }

      deck.audio.pause();
      deck.audio.currentTime = 0;
      deck.audio.volume = Math.max(0, Math.min(1, targetVolume));
      deck.audio.muted = isMutedRef.current;

      if (isHls) {
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: false });
          deck.hls = hls;

          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const onParsed = () => {
              if (settled) return;
              settled = true;
              resolve();
            };
            const onHlsError = (_event: any, data: any) => {
              if (data?.fatal && !settled) {
                settled = true;
                hls.destroy();
                if (deck.hls === hls) {
                  deck.hls = null;
                }
                reject(new Error(data?.details || "HLS stream error"));
              }
            };
            hls.once(Hls.Events.MANIFEST_PARSED, onParsed);
            hls.on(Hls.Events.ERROR, onHlsError);
            hls.loadSource(streamUrl);
            hls.attachMedia(deck.audio);
          });

          if (deck.hls !== hls || isStale?.()) {
            hls.destroy();
            if (deck.hls === hls) deck.hls = null;
            return;
          }
        } else if (deck.audio.canPlayType("application/vnd.apple.mpegurl")) {
          deck.audio.src = streamUrl;
          deck.audio.load();
        } else {
          throw new Error("Trình phát không hỗ trợ định dạng HLS");
        }
      } else {
        deck.audio.src = streamUrl;
        deck.audio.load();
      }

      if (isStale?.()) {
        resetDeck(deck);
        return;
      }

      if (autoPlay) {
        fxEngineRef.current?.resumeIfNeeded();
        const playPromise = deck.audio.play();
        if (playPromise !== undefined) {
          await playPromise;
        }
      }
    },
    [resetDeck]
  );

  const clearStandbyPreload = useCallback(() => {
    preloadGenRef.current += 1;
    const prev = preloadRef.current;
    preloadRef.current = null;
    if (prev && decksRef.current && !crossfadeRef.current.active) {
      const standbyDeck = decksRef.current[prev.standbyDeckId];
      if (standbyDeck.id !== activeDeckRef.current) {
        resetDeck(standbyDeck);
      }
    }
  }, [resetDeck]);

  const cancelCrossfade = useCallback(() => {
    const cf = crossfadeRef.current;
    if (!cf.active) return;

    if (cf.rafId !== null) {
      window.cancelAnimationFrame(cf.rafId);
      cf.rafId = null;
    }
    cf.active = false;
    cf.paused = false;
    cf.lastFrameMs = null;
    cf.preload = null;

    if (decksRef.current) {
      const outgoing = decksRef.current[cf.outgoingDeckId];
      const incoming = decksRef.current[cf.incomingDeckId];
      resetDeck(incoming);
      outgoing.audio.volume = getMasterGain();
      outgoing.audio.muted = isMutedRef.current;
    }
    setIsCrossfading(false);
  }, [getMasterGain, resetDeck]);

  const cancelCrossfadeAndPreload = useCallback(() => {
    autoplayGenRef.current += 1;
    autoplayRequestForSongIdRef.current = null;
    setIsFetchingAutoplay(false);
    cancelCrossfade();
    clearStandbyPreload();
  }, [cancelCrossfade, clearStandbyPreload]);

  const dismissYoutubeAuthToast = useCallback(() => {
    setYoutubeAuthToast(null);
  }, []);

  const resetBotCircuitBreaker = useCallback(() => {
    botOrRateLimitStreakRef.current = 0;
    botCircuitBrokenRef.current = false;
    consecutiveFailuresRef.current = 0;
    setYoutubeAuthToast(null);
  }, []);

  const tripBotCircuitBreaker = useCallback(
    (is429: boolean) => {
      botCircuitBrokenRef.current = true;
      cancelCrossfadeAndPreload();
      setYoutubeAuthToast({
        reason: is429 ? "rate_limit" : "bot",
        message: is429
          ? "Gặp lỗi HTTP 429 liên tiếp. Đã tạm dừng tự chuyển bài và tắt Autoplay/Preload để tránh bị khóa IP. Hãy đăng nhập YouTube trong Settings."
          : "YouTube chặn bot (LOGIN_REQUIRED) liên tiếp. Đã dừng tự nhảy bài và tạm tắt Autoplay/Preload. Bấm đăng nhập YouTube trong Settings để tiếp tục nghe.",
      });
    },
    [cancelCrossfadeAndPreload]
  );

  useEffect(() => {
    if (!window.mochyApi?.onYouTubeAuthChanged) return;
    return window.mochyApi.onYouTubeAuthChanged((acc) => {
      if (acc?.loggedIn) {
        resetBotCircuitBreaker();
        setError(null);
      }
    });
  }, [resetBotCircuitBreaker]);

  const applyCrossfadeVolumes = useCallback(
    (progress: number) => {
      const cf = crossfadeRef.current;
      if (!cf.active || !decksRef.current) return;
      const clamped = Math.max(0, Math.min(1, progress));
      const gain = getMasterGain();
      const outgoing = decksRef.current[cf.outgoingDeckId];
      const incoming = decksRef.current[cf.incomingDeckId];

      const { outGain, inGain } = evaluateTransitionGains(cf.curve, clamped);
      outgoing.audio.volume = Math.max(0, Math.min(1, outGain * gain));
      outgoing.audio.muted = isMutedRef.current;
      incoming.audio.volume = Math.max(0, Math.min(1, inGain * gain));
      incoming.audio.muted = isMutedRef.current;
    },
    [getMasterGain]
  );

  // Sync volume & mute changes smoothly across active deck and active crossfade pair
  useEffect(() => {
    settingsRef.current = settings;
    volumeRef.current = volume;
    isMutedRef.current = isMuted;

    if (!decksRef.current) return;
    if (crossfadeRef.current.active) {
      const cf = crossfadeRef.current;
      const progress = cf.durationMs > 0 ? cf.elapsedMs / cf.durationMs : 0;
      applyCrossfadeVolumes(progress);
    } else {
      const activeAudio = decksRef.current[activeDeckRef.current].audio;
      activeAudio.volume = getMasterGain();
      activeAudio.muted = isMuted;
    }
  }, [settings, volume, isMuted, applyCrossfadeVolumes, getMasterGain]);

  // Cancel active crossfade or stale preload when repeatMode === "one" or both global & custom transitions are disabled
  useEffect(() => {
    if (repeatMode === "one") {
      cancelCrossfade();
      clearStandbyPreload();
      return;
    }
    if (
      (!settings.crossfadeEnabled || settings.crossfadeDuration <= 0) &&
      playlistTransitionsRef.current.size === 0 &&
      !previewTransitionRef.current
    ) {
      cancelCrossfade();
      clearStandbyPreload();
    }
  }, [settings.crossfadeEnabled, settings.crossfadeDuration, repeatMode, cancelCrossfade, clearStandbyPreload]);

  // Cancel pending autoplay fetch if Autoplay is disabled or Repeat mode turns on
  useEffect(() => {
    if (!settings.autoplayEnabled || repeatMode !== "off") {
      autoplayGenRef.current += 1;
      autoplayRequestForSongIdRef.current = null;
      setIsFetchingAutoplay(false);
    }
  }, [settings.autoplayEnabled, repeatMode]);

  // Track played/queued IDs for anti-duplicate Autoplay & preserve valid preload when appending
  useEffect(() => {
    for (const s of queue) {
      if (isValidTrackId(s.id)) {
        playedHistoryIdsRef.current.add(s.id);
      }
    }
    if (crossfadeRef.current.active) return;

    const existing = preloadRef.current;
    if (existing && existing.forSongId === currentSongRef.current?.id) {
      const expectedNext = resolveNextQueueTarget(
        queueIndexRef.current,
        queue,
        repeatModeRef.current,
        isShuffleRef.current
      );
      if (expectedNext && expectedNext.song.id === existing.song.id) {
        return;
      }
    }
    clearStandbyPreload();
  }, [queue, isShuffle, clearStandbyPreload]);

  useEffect(() => {
    activePlaylistIdRef.current = activePlaylistId;
    if (!activePlaylistId || !window.mochyApi) {
      activePlaylistNameRef.current = null;
      return;
    }
    let cancelled = false;
    window.mochyApi
      .getPlaylist(activePlaylistId)
      .then((pl) => {
        if (!cancelled) {
          activePlaylistNameRef.current = pl?.name ?? null;
        }
      })
      .catch(() => {
        if (!cancelled) activePlaylistNameRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [activePlaylistId]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    queueIndexRef.current = queueIndex;
  }, [queueIndex]);

  useEffect(() => {
    repeatModeRef.current = repeatMode;
  }, [repeatMode]);

  useEffect(() => {
    isShuffleRef.current = isShuffle;
  }, [isShuffle]);

  useEffect(() => {
    currentSongRef.current = currentSong;
  }, [currentSong]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  useEffect(() => {
    isOnlineRef.current = isOnline;
  }, [isOnline]);

  useEffect(() => {
    downloadedMapRef.current = downloadedMap;
  }, [downloadedMap]);

  const dismissInfoToast = useCallback(() => {
    if (infoToastTimerRef.current !== null) {
      window.clearTimeout(infoToastTimerRef.current);
      infoToastTimerRef.current = null;
    }
    setInfoToast(null);
  }, []);

  const showInfoToast = useCallback((msg: string) => {
    if (infoToastTimerRef.current !== null) {
      window.clearTimeout(infoToastTimerRef.current);
    }
    setInfoToast(msg);
    infoToastTimerRef.current = window.setTimeout(() => {
      infoToastTimerRef.current = null;
      setInfoToast(null);
    }, 3500);
  }, []);

  const applySinkToAudioAndDecks = useCallback(
    async (deviceId: string): Promise<{ ok: boolean; error?: string }> => {
      const target = (deviceId || "").trim();
      let engineResult: { ok: boolean; error?: string } = { ok: true };

      if (fxEngineRef.current) {
        engineResult = await fxEngineRef.current.setSinkId(target);
      }

      if (decksRef.current) {
        for (const deck of [decksRef.current.A, decksRef.current.B]) {
          const el = deck.audio as any;
          if (typeof el.setSinkId === "function") {
            try {
              await el.setSinkId(target);
            } catch {}
          }
        }
      }

      return engineResult;
    },
    []
  );

  const setOutputDevice = useCallback(
    async (
      deviceId: string,
      label = "",
      options?: { silent?: boolean }
    ): Promise<boolean> => {
      let targetId = (deviceId || "").trim();
      let resolvedLabel = (label || "").trim();

      if (!targetId) {
        await applySinkToAudioAndDecks("");
        selectedOutputIdRef.current = "";
        selectedOutputLabelRef.current = "";
        setSelectedOutputDeviceId("");
        setSelectedOutputDeviceLabel("");
        saveOutputDevice("", "");
        if (!options?.silent) {
          showInfoToast("Đã chuyển âm thanh về Mặc định hệ thống");
        }
        return true;
      }

      let res = await applySinkToAudioAndDecks(targetId);

      // Handle transient hash/permission cache mismatch by re-enumerating once
      if (!res.ok) {
        try {
          const fresh = await enumerateAudioOutputs(false);
          setOutputDevices(fresh.devices);
          setDefaultOutputLabel(fresh.defaultSystemLabel);
          const matched = matchSavedOutputDevice(fresh.devices, targetId, resolvedLabel);
          if (matched) {
            targetId = matched.deviceId;
            resolvedLabel = matched.label;
            res = await applySinkToAudioAndDecks(targetId);
          }
        } catch {}
      }

      if (!res.ok) {
        await applySinkToAudioAndDecks("");
        selectedOutputIdRef.current = "";
        selectedOutputLabelRef.current = "";
        setSelectedOutputDeviceId("");
        setSelectedOutputDeviceLabel("");
        saveOutputDevice("", "");
        if (!options?.silent) {
          showInfoToast("Không thể chuyển sang thiết bị này, đã giữ loa mặc định");
        }
        return false;
      }

      if (!resolvedLabel) {
        resolvedLabel = targetId;
      }
      selectedOutputIdRef.current = targetId;
      selectedOutputLabelRef.current = resolvedLabel;
      setSelectedOutputDeviceId(targetId);
      setSelectedOutputDeviceLabel(resolvedLabel);
      saveOutputDevice(targetId, resolvedLabel);

      if (!options?.silent) {
        showInfoToast(`Đã chuyển âm thanh sang: ${resolvedLabel}`);
      }
      return true;
    },
    [applySinkToAudioAndDecks, showInfoToast]
  );

  const refreshOutputDevices = useCallback(
    async (unlockWithMic = false): Promise<void> => {
      setIsRefreshingOutputs(true);
      try {
        const res = await enumerateAudioOutputs(unlockWithMic);
        setOutputDevices(res.devices);
        setDefaultOutputLabel(res.defaultSystemLabel);
        setOutputPermissionError(res.permissionError);

        const curId = selectedOutputIdRef.current;
        const curLabel = selectedOutputLabelRef.current;
        if (curId) {
          if (res.devices.length > 0) {
            const matched = matchSavedOutputDevice(res.devices, curId, curLabel);
            if (!matched) {
              await setOutputDevice("", "", { silent: true });
              showInfoToast("Thiết bị phát đã ngắt kết nối, đã chuyển về loa mặc định");
            } else if (matched.deviceId !== curId) {
              await setOutputDevice(matched.deviceId, matched.label, { silent: true });
            }
          } else if (!res.needsPermission) {
            await setOutputDevice("", "", { silent: true });
            showInfoToast("Thiết bị phát đã ngắt kết nối, đã chuyển về loa mặc định");
          }
        }
      } finally {
        setIsRefreshingOutputs(false);
      }
    },
    [setOutputDevice, showInfoToast]
  );

  // Restore saved audio output on startup and handle hot-plug devicechange events
  useEffect(() => {
    let disposed = false;
    let debounceTimer: number | null = null;

    const restoreSavedOutput = async () => {
      try {
        const res = await enumerateAudioOutputs(false);
        if (disposed) return;
        setOutputDevices(res.devices);
        setDefaultOutputLabel(res.defaultSystemLabel);
        setOutputPermissionError(res.permissionError);

        const saved = readSavedOutputDevice();
        if (saved.deviceId || saved.label) {
          const matched = matchSavedOutputDevice(res.devices, saved.deviceId, saved.label);
          if (matched) {
            await setOutputDevice(matched.deviceId, matched.label, { silent: true });
          } else if (res.devices.length > 0 || !res.needsPermission) {
            await setOutputDevice("", "", { silent: true });
          }
        }
      } catch {}
    };

    const initTimer = window.setTimeout(() => {
      void restoreSavedOutput();
    }, 150);

    const onDeviceChange = () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refreshOutputDevices(false);
      }, 250);
    };

    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);

    return () => {
      disposed = true;
      window.clearTimeout(initTimer);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
    };
  }, [refreshOutputDevices, setOutputDevice]);

  const refreshDownloadedTracks = useCallback(async () => {
    if (!window.mochyApi?.getDownloadedTracks) return;
    try {
      const list = await window.mochyApi.getDownloadedTracks();
      const map: Record<string, DownloadedTrack> = {};
      for (const t of list || []) {
        if (t?.videoId) {
          map[t.videoId] = t;
        }
      }
      downloadedMapRef.current = map;
      setDownloadedMap(map);
      syncLocalCoverCache(list || []);
    } catch (err) {
      console.warn("[Offline] Failed to load downloaded tracks:", err);
    }
  }, []);

  const downloadTrack = useCallback(
    async (song: Song) => {
      if (!window.mochyApi?.downloadTrack) return;
      if (!isOnlineRef.current) {
        showInfoToast("Cần kết nối mạng để tải bài hát xuống máy");
        return;
      }
      const vid = ((song as any)?.videoId || song?.id || "").trim();
      if (!isValidTrackId(vid)) {
        showInfoToast("Mã bài hát không hợp lệ để tải xuống");
        return;
      }
      const artist = song.artists?.map((a) => a.name).filter(Boolean).join(", ") || "Nghệ sĩ chưa rõ";
      const thumb = getPreferredThumbnailUrl(song.thumbnail, vid);
      let lrc: string | null = null;
      if (currentSongRef.current?.id === vid && lyricsData?.parsed?.isSynced && lyricsData?.lyrics) {
        lrc = lyricsData.lyrics;
      }

      setDownloadProgressMap((prev) => ({
        ...prev,
        [vid]: { videoId: vid, percent: 0, status: "queued" },
      }));

      try {
        await window.mochyApi.downloadTrack({
          videoId: vid,
          title: song.title,
          artist,
          thumbnailUrl: thumb,
          duration: song.duration ?? null,
          lyricsLrc: lrc,
          quality: settingsRef.current.streamQuality || "HIGH",
        });
        await refreshDownloadedTracks();
      } catch (err: any) {
        const msg = extractErrorText(err);
        showInfoToast(`Tải "${song.title}" thất bại: ${msg}`);
        setDownloadProgressMap((prev) => {
          const copy = { ...prev };
          delete copy[vid];
          return copy;
        });
      }
    },
    [lyricsData, refreshDownloadedTracks, showInfoToast]
  );

  const cancelDownload = useCallback(async (videoId: string) => {
    const vid = videoId.trim();
    if (!vid || !window.mochyApi?.cancelDownload) return;
    try {
      await window.mochyApi.cancelDownload(vid);
    } catch {}
    setDownloadProgressMap((prev) => {
      const copy = { ...prev };
      delete copy[vid];
      return copy;
    });
  }, []);

  const deleteDownloadedTrack = useCallback(
    async (videoId: string) => {
      const vid = videoId.trim();
      if (!vid || !window.mochyApi?.deleteDownloadedTrack) return;
      try {
        await window.mochyApi.deleteDownloadedTrack(vid);
        await refreshDownloadedTracks();
        showInfoToast("Đã xóa file nhạc khỏi bộ nhớ cục bộ");
      } catch (err) {
        console.warn("[Offline] Failed to delete downloaded track:", err);
      }
    },
    [refreshDownloadedTracks, showInfoToast]
  );

  // Track online/offline state and subscribe to local downloader index + progress events
  useEffect(() => {
    const onOnline = () => {
      isOnlineRef.current = true;
      setIsOnline(true);
    };
    const onOffline = () => {
      isOnlineRef.current = false;
      setIsOnline(false);
      showInfoToast("Mất kết nối mạng: Đã chuyển sang Chế độ Offline");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    refreshDownloadedTracks();

    const unlistenProgress = window.mochyApi?.onDownloadProgress?.((evt) => {
      if (!evt?.videoId) return;
      if (evt.status === "preparing_ffmpeg") {
        if (!ffmpegToastShownRef.current) {
          ffmpegToastShownRef.current = true;
          showInfoToast(evt.message || "Đang chuẩn bị bộ chuyển đổi MP3...");
        }
      } else {
        ffmpegToastShownRef.current = false;
      }

      if (evt.status === "completed") {
        setDownloadProgressMap((prev) => {
          const copy = { ...prev };
          delete copy[evt.videoId];
          return copy;
        });
        refreshDownloadedTracks();
      } else if (evt.status === "cancelled" || evt.status === "error") {
        setDownloadProgressMap((prev) => {
          const copy = { ...prev };
          delete copy[evt.videoId];
          return copy;
        });
      } else {
        setDownloadProgressMap((prev) => ({
          ...prev,
          [evt.videoId]: evt,
        }));
      }
    });

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      unlistenProgress?.();
      if (infoToastTimerRef.current !== null) {
        window.clearTimeout(infoToastTimerRef.current);
      }
    };
  }, [refreshDownloadedTracks, showInfoToast]);

  const getCurrentTime = useCallback(() => {
    return audioRef.current?.currentTime ?? 0;
  }, []);

  const syncDiscordPresenceNow = useCallback(async () => {
    if (!window.mochyApi?.updateDiscordPresence) return;
    if (!settingsRef.current.discordRpcEnabled) return;
    const song = currentSongRef.current;
    if (!song) return;

    const artist =
      song.artists?.map((a) => a.name).filter(Boolean).join(", ") || "Nghệ sĩ chưa rõ";
    const thumbnailUrl = getPreferredThumbnailUrl(song.thumbnail, song.videoId || song.id);
    const audioEl = decksRef.current?.[activeDeckRef.current]?.audio;
    const rawDuration =
      audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
        ? audioEl.duration
        : durationRef.current > 0
          ? durationRef.current
          : song.duration || 0;
    const currentTimeSecs = Math.max(0, getCurrentTime());
    const videoId = (song.videoId || song.id || "").trim() || null;

    try {
      const status = await window.mochyApi.updateDiscordPresence({
        title: song.title,
        artist,
        thumbnailUrl,
        durationSecs: rawDuration > 0 ? rawDuration : null,
        currentTimeSecs,
        isPlaying: isPlayingRef.current,
        videoId,
      });
      setDiscordStatus(status);
    } catch {
      // Never block or lag playback if Discord IPC is unavailable
    }
  }, [getCurrentTime]);

  useEffect(() => {
    const api = window.mochyApi;
    if (!api) return;
    const unlisten = api.onDiscordStatusChanged?.((st) => {
      setDiscordStatus(st);
    });
    if (settingsRef.current.discordRpcEnabled) {
      api.getDiscordRpcStatus?.().then(setDiscordStatus).catch(() => {});
    }
    const handleUnload = () => {
      const song = currentSongRef.current;
      const playedSecs = playedSecondsRef.current;
      if (song && playedSecs >= 5) {
        playedSecondsRef.current = 0;
        api.addHistory?.(song.id, playedSecs, song).catch?.(() => {});
      }
      api.clearDiscordPresence?.().catch(() => {});
    };
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      unlisten?.();
      window.removeEventListener("beforeunload", handleUnload);
      if (discordSyncTimerRef.current !== null) {
        window.clearTimeout(discordSyncTimerRef.current);
      }
      if (discordSeekTimerRef.current !== null) {
        window.clearTimeout(discordSeekTimerRef.current);
      }
    };
  }, []);

  const roundedDuration = Math.round(duration || 0);
  useEffect(() => {
    const api = window.mochyApi;
    if (!api) return;

    if (discordSyncTimerRef.current !== null) {
      window.clearTimeout(discordSyncTimerRef.current);
      discordSyncTimerRef.current = null;
    }

    if (!settings.discordRpcEnabled) {
      if (discordSeekTimerRef.current !== null) {
        window.clearTimeout(discordSeekTimerRef.current);
        discordSeekTimerRef.current = null;
      }
      api.clearDiscordPresence?.().then(setDiscordStatus).catch(() => {});
      return;
    }

    if (!currentSong) {
      api.getDiscordRpcStatus?.().then(setDiscordStatus).catch(() => {});
      return;
    }

    discordSyncTimerRef.current = window.setTimeout(() => {
      syncDiscordPresenceNow();
    }, 250);
  }, [currentSong?.id, isPlaying, roundedDuration, settings.discordRpcEnabled, syncDiscordPresenceNow]);

  const recordHistory = useCallback(() => {
    const song = currentSongRef.current;
    const playedSecs = playedSecondsRef.current;
    if (song && playedSecs >= 5) {
      playedSecondsRef.current = 0;
      if (window.mochyApi) {
        window.mochyApi.addHistory(song.id, playedSecs, song);
      }
      lastRecordedSongIdRef.current = song.id;
    }
  }, []);

  const finishCrossfade = useCallback(() => {
    const cf = crossfadeRef.current;
    if (!cf.active || !decksRef.current) return;

    if (cf.rafId !== null) {
      window.cancelAnimationFrame(cf.rafId);
      cf.rafId = null;
    }
    cf.active = false;
    cf.paused = false;
    cf.lastFrameMs = null;
    previewTransitionRef.current = null;

    const preload = cf.preload;
    cf.preload = null;
    preloadRef.current = null;

    const outgoing = decksRef.current[cf.outgoingDeckId];
    const incoming = decksRef.current[cf.incomingDeckId];

    recordHistory();
    resetDeck(outgoing);

    incoming.audio.volume = getMasterGain();
    incoming.audio.muted = isMutedRef.current;

    activeDeckRef.current = incoming.id;
    audioRef.current = incoming.audio;
    setActiveDeck(incoming.id);
    setIsCrossfading(false);

    if (!preload) return;

    const myGen = ++loadGenRef.current;
    const promotedSong = preload.song;
    playedHistoryIdsRef.current.add(promotedSong.id);
    const nextAudioDur =
      Number.isFinite(incoming.audio.duration) && incoming.audio.duration > 0
        ? incoming.audio.duration
        : promotedSong.duration || 0;

    playedSecondsRef.current = Math.floor(incoming.audio.currentTime || 0);
    lastSavedResumeSecRef.current = -1;
    consecutiveFailuresRef.current = 0;

    setCurrentSong(promotedSong);
    setQueueIndex(preload.nextIndex);
    setDuration(nextAudioDur);
    if (preload.streamInfo) {
      setStreamInfo(preload.streamInfo);
    }
    setLyricsData(null);
    setIsLoadingStream(false);
    setError(null);
    setIsPlaying(!incoming.audio.paused);

    if (window.mochyApi) {
      window.mochyApi.upsertSong(promotedSong);
      window.mochyApi.isLiked(promotedSong.id).then((liked) => {
        if (loadGenRef.current === myGen) {
          setIsLiked(liked);
        }
      });
    }

    preload.lyricsPromise
      .then((res) => {
        if (loadGenRef.current === myGen && res) {
          setLyricsData(res);
        }
      })
      .catch((err) => {
        console.warn("[Crossfade] Lyrics resolve warning:", err);
      });
  }, [getMasterGain, recordHistory, resetDeck]);

  const startCrossfade = useCallback(
    async (remainingSec: number) => {
      if (!decksRef.current) return;
      const cf = crossfadeRef.current;
      const preload = preloadRef.current;

      if (
        cf.active ||
        !preload ||
        preload.status !== "ready" ||
        preload.forSongId !== currentSongRef.current?.id
      ) {
        return;
      }

      const outgoing = decksRef.current[activeDeckRef.current];
      const incoming = decksRef.current[preload.standbyDeckId];
      if (outgoing.id === incoming.id || outgoing.audio.paused) return;

      const plan =
        preload.plan ??
        resolveTransitionPlan(currentSongRef.current?.id || "", preload.song.id);
      if (!plan || plan.overlapSec <= 0) return;

      const fadeDurationSec = Math.max(0.5, Math.min(plan.overlapSec, remainingSec));

      cf.active = true;
      cf.outgoingDeckId = outgoing.id;
      cf.incomingDeckId = incoming.id;
      cf.durationMs = fadeDurationSec * 1000;
      cf.elapsedMs = 0;
      cf.lastFrameMs = performance.now();
      cf.paused = false;
      cf.curve = plan.curve;
      cf.preload = preload;
      setIsCrossfading(true);

      const durIn = Number.isFinite(incoming.audio.duration) ? incoming.audio.duration : 0;
      const clampedEntry =
        durIn > 4
          ? Math.max(0, Math.min(plan.entryOffsetSec, durIn - 2))
          : Math.max(0, plan.entryOffsetSec);
      try {
        incoming.audio.currentTime = clampedEntry;
      } catch {}
      incoming.audio.volume = 0;
      incoming.audio.muted = isMutedRef.current;

      try {
        fxEngineRef.current?.resumeIfNeeded();
        const playPromise = incoming.audio.play();
        if (playPromise !== undefined) {
          await playPromise;
        }
      } catch (err) {
        console.error("[Crossfade] Failed to start incoming deck:", err);
        cancelCrossfade();
        clearStandbyPreload();
        return;
      }

      // Guard against cancellation while await resolved
      if (!cf.active || cf.preload !== preload) {
        resetDeck(incoming);
        return;
      }

      const step = (now: number) => {
        const runtime = crossfadeRef.current;
        if (!runtime.active) return;

        if (!runtime.paused) {
          const prev = runtime.lastFrameMs ?? now;
          const dt = Math.max(0, Math.min(100, now - prev));
          runtime.elapsedMs += dt;
          runtime.lastFrameMs = now;

          const progress = Math.min(1, runtime.elapsedMs / runtime.durationMs);
          applyCrossfadeVolumes(progress);

          if (progress >= 1) {
            finishCrossfade();
            return;
          }
        } else {
          runtime.lastFrameMs = now;
        }

        runtime.rafId = window.requestAnimationFrame(step);
      };

      cf.rafId = window.requestAnimationFrame(step);
    },
    [
      applyCrossfadeVolumes,
      cancelCrossfade,
      clearStandbyPreload,
      finishCrossfade,
      resetDeck,
      resolveTransitionPlan,
    ]
  );

  const preloadNextTrackOnStandby = useCallback(
    async (forSongId: string) => {
      if (!decksRef.current || !window.mochyApi) return;
      if (crossfadeRef.current.active || botCircuitBrokenRef.current) return;

      const offlineIds = !isOnlineRef.current
        ? new Set(Object.keys(downloadedMapRef.current))
        : null;
      const target = resolveNextQueueTarget(
        queueIndexRef.current,
        queueRef.current,
        repeatModeRef.current,
        isShuffleRef.current,
        offlineIds
      );
      if (!target) return;

      const nextRawId = (target.song as any)?.videoId || target.song?.id || (target.song as any)?.browseId;
      if (!isValidTrackId(nextRawId)) return;

      const cleanNextId = nextRawId.trim();
      const plan = resolveTransitionPlan(forSongId, cleanNextId);
      if (!plan) return;

      const nextSongObj: Song = {
        ...target.song,
        id: cleanNextId,
        videoId: cleanNextId,
      };

      const standbyDeckId: DeckId = activeDeckRef.current === "A" ? "B" : "A";
      const standbyDeck = decksRef.current[standbyDeckId];
      const gen = ++preloadGenRef.current;

      const artist = nextSongObj.artists[0]?.name || "";
      const skipPreloadLyrics = getTrackDurationSec(nextSongObj) > LONG_TRACK_LYRICS_SKIP_SEC;
      const lyricsPromise = skipPreloadLyrics
        ? Promise.resolve(null)
        : window.mochyApi
            .getLyrics(nextSongObj.title, artist, nextSongObj.duration ?? undefined, cleanNextId, !isOnlineRef.current)
            .catch(() => null);

      const entry: PreloadedTrack = {
        gen,
        forSongId,
        song: nextSongObj,
        nextIndex: target.nextIndex,
        streamInfo: null,
        standbyDeckId,
        status: "loading",
        lyricsPromise,
        plan,
      };
      preloadRef.current = entry;

      const isStale = () =>
        preloadGenRef.current !== gen ||
        crossfadeRef.current.active ||
        currentSongRef.current?.id !== forSongId;

      try {
        let playback: any = null;
        if (downloadedMapRef.current[cleanNextId] && window.mochyApi.getLocalPlayback) {
          playback = await window.mochyApi.getLocalPlayback(cleanNextId);
        }
        if (!playback?.streamUrl) {
          if (!isOnlineRef.current && !cleanNextId.startsWith("local:")) {
            if (preloadRef.current === entry) preloadRef.current = null;
            return;
          }
          playback = await window.mochyApi.getStream(
            cleanNextId,
            settingsRef.current.streamQuality || "HIGH"
          );
        }
        if (isStale() || !playback?.streamUrl) {
          if (preloadRef.current === entry) preloadRef.current = null;
          return;
        }

        entry.streamInfo = buildStreamInfo(playback);
        const isHls = Boolean(playback?.format?.isHls) || playback.streamUrl.includes("/hls?");

        await attachStreamToDeck(standbyDeck, playback.streamUrl, isHls, 0, false, isStale);

        if (isStale()) {
          resetDeck(standbyDeck);
          if (preloadRef.current === entry) preloadRef.current = null;
          return;
        }

        entry.status = "ready";
        botOrRateLimitStreakRef.current = 0;
        console.log("[Crossfade] Preloaded next track on Deck", standbyDeckId, ":", nextSongObj.title);
      } catch (err) {
        console.warn("[Crossfade] Standby preload failed (will fall back to standard transition):", err);
        if (preloadRef.current === entry) {
          entry.status = "error";
        }
        const block = classifyYouTubeBlockError(err);
        if (block.blocked) {
          botOrRateLimitStreakRef.current += 1;
          if (botOrRateLimitStreakRef.current >= 2) {
            tripBotCircuitBreaker(block.is429);
          }
        }
      }
    },
    [attachStreamToDeck, resetDeck, tripBotCircuitBreaker]
  );

  // Use ref bridges so listeners bound once on Deck A & Deck B always invoke latest handlers
  const handleSongEndedRef = useRef<() => void>(() => {});
  const onActiveTimeUpdateRef = useRef<(deck: DeckSlot) => void>(() => {});

  const loadAndPlay = useCallback(
    async (song: Song) => {
      cancelCrossfadeAndPreload();
      if (!startingPreviewRef.current) {
        previewTransitionRef.current = null;
      }

      const targetVideoId = (song as any)?.videoId || song?.id || (song as any)?.browseId;
      if (!isValidTrackId(targetVideoId)) {
        console.warn("[PlayerContext] Cannot play song without valid trackId:", song);
        setError(`Mã bài hát không hợp lệ (${targetVideoId || "undefined"}).`);
        setIsLoadingStream(false);
        return;
      }

      const myGen = ++loadGenRef.current;
      const cleanId = targetVideoId.trim();
      const validSong: Song = {
        ...song,
        id: cleanId,
        videoId: cleanId,
      };

      recordHistory();
      playedHistoryIdsRef.current.add(cleanId);
      playedSecondsRef.current = 0;
      lastSavedResumeSecRef.current = -1;
      setCurrentSong(validSong);
      setError(null);
      setIsLoadingStream(true);
      setLyricsData(null);
      setDuration(validSong.duration || 0);

      if (window.mochyApi) {
        window.mochyApi.upsertSong(validSong);
        window.mochyApi.isLiked(cleanId).then((liked) => {
          if (loadGenRef.current === myGen) {
            setIsLiked(liked);
          }
        });
      }

      // 1. Local-first Hybrid Playback: check local disk before touching YouTube API
      let localPlayback: any = null;
      if (downloadedMapRef.current[cleanId] && window.mochyApi?.getLocalPlayback) {
        try {
          localPlayback = await window.mochyApi.getLocalPlayback(cleanId);
        } catch (err) {
          console.warn("[PlayerContext] getLocalPlayback warning:", err);
        }
      }
      if (loadGenRef.current !== myGen) return;

      if (!localPlayback?.streamUrl && !isOnlineRef.current && !cleanId.startsWith("local:")) {
        setIsLoadingStream(false);
        setIsPlaying(false);
        showInfoToast("Bài hát này chưa được tải xuống, cần kết nối mạng để phát");
        return;
      }

      try {
        const playback =
          localPlayback?.streamUrl
            ? localPlayback
            : await window.mochyApi.getStream(
                cleanId,
                settingsRef.current.streamQuality || "HIGH"
              );
        if (loadGenRef.current !== myGen) return;

        const info = buildStreamInfo(playback);
        if (info) setStreamInfo(info);

        const activeSlot = decksRef.current?.[activeDeckRef.current];
        if (activeSlot && playback?.streamUrl) {
          const isHls = Boolean(playback?.format?.isHls) || playback.streamUrl.includes("/hls?");

          await attachStreamToDeck(
            activeSlot,
            playback.streamUrl,
            isHls,
            getMasterGain(),
            true,
            () => loadGenRef.current !== myGen
          );

          if (loadGenRef.current !== myGen) return;

          setIsPlaying(true);
          consecutiveFailuresRef.current = 0;
          botOrRateLimitStreakRef.current = 0;
          botCircuitBrokenRef.current = false;
          console.log("[PlayerContext] audio.play() succeeded on Deck", activeSlot.id);
        }
      } catch (err: any) {
        if (loadGenRef.current !== myGen) return;
        console.error("Stream extraction failed:", err);
        setIsPlaying(false);

        const errText = extractErrorText(err);
        const block = classifyYouTubeBlockError(err);

        if (block.blocked) {
          botOrRateLimitStreakRef.current += 1;
          setError(
            block.is429
              ? "YouTube đang giới hạn tần suất (HTTP 429). Vui lòng đăng nhập YouTube trong Settings."
              : "YouTube yêu cầu xác thực chống bot (LOGIN_REQUIRED). Vui lòng đăng nhập YouTube trong Settings."
          );
          if (botOrRateLimitStreakRef.current >= 2) {
            tripBotCircuitBreaker(block.is429);
            return;
          }
        } else {
          setError("Lỗi tải luồng nhạc: " + (errText || "Không thể phát bài hát này"));
        }

        if (
          !botCircuitBrokenRef.current &&
          !settingsRef.current.dontSkipOnFailure &&
          queueRef.current.length > 1 &&
          consecutiveFailuresRef.current < 3
        ) {
          consecutiveFailuresRef.current += 1;
          setTimeout(() => {
            if (loadGenRef.current === myGen && !botCircuitBrokenRef.current) {
              handleSongEndedRef.current();
            }
          }, 1500);
        }
      } finally {
        if (loadGenRef.current === myGen) {
          setIsLoadingStream(false);
        }
      }

      // 2. Fetch lyrics concurrently (skip long mixes > 20m to avoid bogus matches & wasted requests)
      if (getTrackDurationSec(validSong) <= LONG_TRACK_LYRICS_SKIP_SEC) {
        try {
          const artist = validSong.artists[0]?.name || "";
          const result = await window.mochyApi.getLyrics(
            validSong.title,
            artist,
            validSong.duration ?? undefined,
            cleanId,
            !isOnlineRef.current
          );
          if (loadGenRef.current === myGen && result) {
            setLyricsData(result);
          }
        } catch (err) {
          console.warn("Failed to load lyrics:", err);
        }
      }
    },
    [attachStreamToDeck, cancelCrossfadeAndPreload, getMasterGain, recordHistory, tripBotCircuitBreaker]
  );

  const triggerSmartAutoplay = useCallback(
    async (seedSong: Song, autoPlayOnFinish = false) => {
      if (
        !isOnlineRef.current ||
        botCircuitBrokenRef.current ||
        !settingsRef.current.autoplayEnabled ||
        repeatModeRef.current !== "off"
      ) {
        if (autoPlayOnFinish) setIsPlaying(false);
        return;
      }
      if (!autoPlayOnFinish && autoplayRequestForSongIdRef.current === seedSong.id) {
        return;
      }

      autoplayRequestForSongIdRef.current = seedSong.id;
      const myGen = ++autoplayGenRef.current;
      setIsFetchingAutoplay(true);

      playedHistoryIdsRef.current.add(seedSong.id);
      for (const s of queueRef.current) {
        if (isValidTrackId(s.id)) playedHistoryIdsRef.current.add(s.id);
      }

      try {
        const rec = await findAutoplayRecommendation(
          seedSong,
          playedHistoryIdsRef.current,
          activePlaylistNameRef.current
        );
        if (autoplayGenRef.current !== myGen) return;
        if (!autoPlayOnFinish && currentSongRef.current?.id !== seedSong.id) return;

        if (!rec) {
          if (autoPlayOnFinish) setIsPlaying(false);
          return;
        }

        const nextSongItem = rec.song;
        playedHistoryIdsRef.current.add(nextSongItem.id);

        const baseQueue = queueRef.current.length > 0 ? queueRef.current : [seedSong];
        const nextQueue = [...baseQueue, nextSongItem];
        const nextIndex = nextQueue.length - 1;

        queueRef.current = nextQueue;
        setQueue(nextQueue);

        console.log(
          `[SmartAutoplay] Queued [${rec.classification.label}] (${rec.query}): ${nextSongItem.title}`
        );

        if (autoPlayOnFinish) {
          queueIndexRef.current = nextIndex;
          setQueueIndex(nextIndex);
          await loadAndPlay(nextSongItem);
          return;
        }

        // If already inside Crossfade preload window, preload immediately onto standby deck
        const activeAudio = decksRef.current?.[activeDeckRef.current].audio;
        const cfSec = getEffectiveCrossfadeSec();
        if (
          activeAudio &&
          cfSec > 0 &&
          Number.isFinite(activeAudio.duration) &&
          activeAudio.duration >= cfSec * 2 &&
          activeAudio.duration - activeAudio.currentTime <= cfSec + PRELOAD_LEAD_SECONDS &&
          !crossfadeRef.current.active &&
          (!preloadRef.current || preloadRef.current.forSongId !== seedSong.id)
        ) {
          preloadNextTrackOnStandby(seedSong.id);
        }
      } catch (err) {
        console.warn("[SmartAutoplay] Failed:", err);
        const block = classifyYouTubeBlockError(err);
        if (block.blocked) {
          botOrRateLimitStreakRef.current += 1;
          if (botOrRateLimitStreakRef.current >= 2) {
            tripBotCircuitBreaker(block.is429);
          }
        }
        if (autoPlayOnFinish) setIsPlaying(false);
      } finally {
        if (autoplayGenRef.current === myGen) {
          setIsFetchingAutoplay(false);
        }
      }
    },
    [getEffectiveCrossfadeSec, loadAndPlay, preloadNextTrackOnStandby, tripBotCircuitBreaker]
  );

  const handleSongEnded = useCallback(() => {
    const curRepeat = repeatModeRef.current;
    const curQueue = queueRef.current;
    const curIdx = queueIndexRef.current;
    const curShuffle = isShuffleRef.current;

    if (curRepeat === "one") {
      const activeAudio = decksRef.current?.[activeDeckRef.current].audio;
      if (activeAudio) {
        activeAudio.currentTime = 0;
        activeAudio.volume = getMasterGain();
        activeAudio.play().catch((err) => console.error("[AudioPlayError]", err));
        if (settingsRef.current.discordRpcEnabled) {
          if (discordSyncTimerRef.current !== null) {
            window.clearTimeout(discordSyncTimerRef.current);
          }
          discordSyncTimerRef.current = window.setTimeout(() => {
            syncDiscordPresenceNow();
          }, 250);
        }
      }
      return;
    }

    const offlineIds = !isOnlineRef.current
      ? new Set(Object.keys(downloadedMapRef.current))
      : null;
    const nextTarget = resolveNextQueueTarget(curIdx, curQueue, curRepeat, curShuffle, offlineIds);
    if (!nextTarget) {
      if (
        isOnlineRef.current &&
        settingsRef.current.autoplayEnabled &&
        curRepeat === "off" &&
        currentSongRef.current
      ) {
        triggerSmartAutoplay(currentSongRef.current, true);
        return;
      }
      setIsPlaying(false);
      return;
    }

    setQueueIndex(nextTarget.nextIndex);
    loadAndPlay(nextTarget.song);
  }, [getMasterGain, loadAndPlay, triggerSmartAutoplay]);

  handleSongEndedRef.current = handleSongEnded;

  onActiveTimeUpdateRef.current = (deck: DeckSlot) => {
    const audio = deck.audio;
    const cur = audio.currentTime;
    const curFloor = Math.floor(cur);
    playedSecondsRef.current = curFloor;

    // Persist resume position silently every 5s WITHOUT setting React state
    if (
      settingsRef.current.saveLastState &&
      currentSongRef.current &&
      cur > 3 &&
      curFloor % 5 === 0 &&
      curFloor !== lastSavedResumeSecRef.current
    ) {
      lastSavedResumeSecRef.current = curFloor;
      const item = {
        song: currentSongRef.current,
        currentTime: cur,
        duration: audio.duration || 0,
        timestamp: Date.now(),
      };
      try {
        localStorage.setItem("tay_music_resume", JSON.stringify(item));
      } catch {}
    }

    const song = currentSongRef.current;
    const dur = audio.duration;
    if (!song || !Number.isFinite(dur) || dur <= 0 || audio.paused) {
      return;
    }

    const offlineIds = !isOnlineRef.current
      ? new Set(Object.keys(downloadedMapRef.current))
      : null;
    const nextTarget = resolveNextQueueTarget(
      queueIndexRef.current,
      queueRef.current,
      repeatModeRef.current,
      isShuffleRef.current,
      offlineIds
    );
    const nextTargetId = nextTarget
      ? ((nextTarget.song as any)?.videoId || nextTarget.song?.id || "").trim()
      : null;
    const plan = resolveTransitionPlan(song.id, nextTargetId);

    const remaining = dur - cur;
    const cfLead = plan ? plan.fadeOutBeforeEndSec : getEffectiveCrossfadeSec();
    const autoplayLeadSec = Math.max(20, cfLead + PRELOAD_LEAD_SECONDS + 3);

    // 1. Smart Autoplay trigger (15-20s before end on final track when Repeat is OFF & Online)
    if (
      isOnlineRef.current &&
      !botCircuitBrokenRef.current &&
      settingsRef.current.autoplayEnabled &&
      repeatModeRef.current === "off" &&
      remaining <= autoplayLeadSec &&
      remaining > 1.5 &&
      nextTarget === null &&
      autoplayRequestForSongIdRef.current !== song.id &&
      !crossfadeRef.current.active
    ) {
      triggerSmartAutoplay(song, false);
    }

    // 2. Crossfade / Per-pair Custom Transition scheduling
    if (
      botCircuitBrokenRef.current ||
      !plan ||
      repeatModeRef.current === "one" ||
      dur < Math.max(2, plan.fadeOutBeforeEndSec + 1.5)
    ) {
      return;
    }

    if (
      !crossfadeRef.current.active &&
      remaining <= plan.fadeOutBeforeEndSec + PRELOAD_LEAD_SECONDS &&
      remaining > plan.overlapSec * 0.35 &&
      (!preloadRef.current || preloadRef.current.forSongId !== song.id)
    ) {
      preloadNextTrackOnStandby(song.id);
    }

    if (
      !crossfadeRef.current.active &&
      remaining <= plan.fadeOutBeforeEndSec &&
      remaining > 0.2 &&
      preloadRef.current?.status === "ready" &&
      preloadRef.current.forSongId === song.id
    ) {
      startCrossfade(remaining);
    }
  };

  // Initialize Dual Decks (Deck A & Deck B) & Web Audio FX Bus ONCE for the app lifetime
  useEffect(() => {
    const createDeck = (id: DeckId): DeckSlot => {
      const audio = new Audio();
      // MUST set crossOrigin before assigning src so Web Audio MediaElementAudioSourceNode never outputs silence
      audio.crossOrigin = "anonymous";
      audio.volume = id === "A" ? getMasterGain() : 0;
      audio.preload = "auto";
      return { id, audio, hls: null };
    };

    const deckA = createDeck("A");
    const deckB = createDeck("B");
    decksRef.current = { A: deckA, B: deckB };
    activeDeckRef.current = "A";
    audioRef.current = deckA.audio;

    try {
      const fxEngine = new AudioFxEngine();
      fxEngine.attachDecks(deckA.audio, deckB.audio);
      fxEngine.applyState(audioFxRef.current, settingsRef.current.evenOutVolume);
      fxEngineRef.current = fxEngine;
    } catch (err) {
      console.warn("[AudioFxEngine] Web Audio initialization fallback:", err);
    }

    const bindDeckEvents = (deck: DeckSlot) => {
      const { audio } = deck;

      const onPlay = () => {
        if (activeDeckRef.current !== deck.id) return;
        setIsPlaying(true);
      };

      const onPause = () => {
        if (activeDeckRef.current !== deck.id) return;
        if (crossfadeRef.current.active && !crossfadeRef.current.paused) {
          // Outgoing deck finished playing naturally? Handled by onEnded.
          return;
        }
        setIsPlaying(false);
        if (settingsRef.current.saveLastState && currentSongRef.current && audio.currentTime > 2) {
          const item = {
            song: currentSongRef.current,
            currentTime: audio.currentTime,
            duration: audio.duration || 0,
            timestamp: Date.now(),
          };
          setResumeData(item);
          try {
            localStorage.setItem("tay_music_resume", JSON.stringify(item));
          } catch {}
        }
      };

      const onTimeUpdate = () => {
        if (activeDeckRef.current !== deck.id) return;
        onActiveTimeUpdateRef.current(deck);
      };

      const onLoadedMetadata = () => {
        if (activeDeckRef.current !== deck.id) return;
        setDuration(audio.duration || 0);
      };

      const onEnded = () => {
        if (crossfadeRef.current.active && crossfadeRef.current.outgoingDeckId === deck.id) {
          finishCrossfade();
          return;
        }
        if (activeDeckRef.current !== deck.id) return;
        console.log("[Audio] Track ended on Deck", deck.id);
        recordHistory();
        handleSongEndedRef.current();
      };

      const onError = () => {
        // Ignore standby preload errors cleanly so active playback never breaks
        if (activeDeckRef.current !== deck.id) {
          if (crossfadeRef.current.active && crossfadeRef.current.incomingDeckId === deck.id) {
            cancelCrossfade();
            clearStandbyPreload();
          }
          return;
        }
        // Ignore expected error after removing src attribute during reset
        if (!audio.currentSrc) return;
        const err = audio.error;
        console.error("[HTML5 Audio Error]", {
          deck: deck.id,
          code: err?.code,
          message: err?.message,
          networkState: audio.networkState,
          readyState: audio.readyState,
        });
        setIsLoadingStream(false);
        setIsPlaying(false);
        setError(
          `Lỗi phát âm thanh [Mã ${err?.code || 0}]: ${err?.message || "Không thể giải mã dữ liệu"}`
        );
      };

      const onWaiting = () => {
        if (activeDeckRef.current !== deck.id) return;
        setIsLoadingStream(true);
      };

      const onCanPlay = () => {
        if (activeDeckRef.current !== deck.id) return;
        setIsLoadingStream(false);
      };

      const onPlaying = () => {
        if (activeDeckRef.current !== deck.id) return;
        setIsLoadingStream(false);
        setIsPlaying(true);
      };

      audio.addEventListener("play", onPlay);
      audio.addEventListener("pause", onPause);
      audio.addEventListener("waiting", onWaiting);
      audio.addEventListener("canplay", onCanPlay);
      audio.addEventListener("playing", onPlaying);
      audio.addEventListener("timeupdate", onTimeUpdate);
      audio.addEventListener("loadedmetadata", onLoadedMetadata);
      audio.addEventListener("ended", onEnded);
      audio.addEventListener("error", onError);

      return () => {
        audio.removeEventListener("play", onPlay);
        audio.removeEventListener("pause", onPause);
        audio.removeEventListener("waiting", onWaiting);
        audio.removeEventListener("canplay", onCanPlay);
        audio.removeEventListener("playing", onPlaying);
        audio.removeEventListener("timeupdate", onTimeUpdate);
        audio.removeEventListener("loadedmetadata", onLoadedMetadata);
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("error", onError);
      };
    };

    const unbindA = bindDeckEvents(deckA);
    const unbindB = bindDeckEvents(deckB);

    return () => {
      if (crossfadeRef.current.rafId !== null) {
        window.cancelAnimationFrame(crossfadeRef.current.rafId);
        crossfadeRef.current.rafId = null;
      }
      crossfadeRef.current.active = false;
      unbindA();
      unbindB();
      resetDeck(deckA);
      resetDeck(deckB);
      fxEngineRef.current?.dispose();
      fxEngineRef.current = null;
      decksRef.current = null;
      audioRef.current = null;
    };
  }, [cancelCrossfade, clearStandbyPreload, finishCrossfade, getMasterGain, recordHistory, resetDeck]);

  const playSong = async (
    rawSong: Song,
    newQueue?: Song[],
    sourcePlaylistId?: string | null
  ) => {
    if (!rawSong) return;

    // Allow manual user play attempt even if circuit breaker paused auto-skip/autoplay earlier
    botCircuitBrokenRef.current = false;

    const rawId = (rawSong as any)?.videoId || rawSong?.id || (rawSong as any)?.browseId;
    if (!isValidTrackId(rawId)) {
      console.warn("[PlayerContext] playSong rejected invalid trackId:", rawId, rawSong);
      setError(`Mã bài hát không hợp lệ (${rawId || "undefined"}).`);
      return;
    }

    if (sourcePlaylistId !== undefined) {
      setActivePlaylistId(sourcePlaylistId);
    }

    const cleanSong: Song = {
      ...rawSong,
      id: rawId.trim(),
      videoId: rawId.trim(),
    };

    let targetQueue = queue;

    if (newQueue && newQueue.length > 0) {
      targetQueue = newQueue
        .map((s) => {
          const sid = (s as any)?.videoId || s?.id;
          return { ...s, id: sid, videoId: sid };
        })
        .filter((s) => isValidTrackId(s.id));

      let targetIndex = targetQueue.findIndex((s) => s.id === cleanSong.id);
      if (targetIndex === -1) {
        targetQueue = [cleanSong, ...targetQueue];
        targetIndex = 0;
      }
      setQueue(targetQueue);
      setQueueIndex(targetIndex);
      if (!settingsRef.current.keepShuffleOn) {
        setIsShuffle(false);
      }
    } else {
      const existingIdx = queue.findIndex((s) => s.id === cleanSong.id);
      if (existingIdx !== -1) {
        setQueueIndex(existingIdx);
      } else {
        const updated = [cleanSong, ...queue];
        setQueue(updated);
        setQueueIndex(0);
      }
    }

    await loadAndPlay(cleanSong);
  };

  const togglePlay = () => {
    if (!decksRef.current || !currentSong) return;
    const cf = crossfadeRef.current;

    if (cf.active) {
      const outgoing = decksRef.current[cf.outgoingDeckId];
      const incoming = decksRef.current[cf.incomingDeckId];
      if (!cf.paused) {
        cf.paused = true;
        cf.lastFrameMs = null;
        outgoing.audio.pause();
        incoming.audio.pause();
        setIsPlaying(false);
      } else {
        fxEngineRef.current?.resumeIfNeeded();
        cf.paused = false;
        cf.lastFrameMs = performance.now();
        outgoing.audio.play().catch(console.error);
        incoming.audio.play().catch(console.error);
        setIsPlaying(true);
      }
      return;
    }

    const activeAudio = decksRef.current[activeDeckRef.current].audio;
    if (isPlaying) {
      activeAudio.pause();
    } else {
      fxEngineRef.current?.resumeIfNeeded();
      activeAudio.play().catch(console.error);
    }
  };

  const nextSong = () => {
    cancelCrossfadeAndPreload();
    if (queue.length === 0) return;

    const offlineIds = !isOnlineRef.current
      ? new Set(Object.keys(downloadedMapRef.current))
      : null;

    if (offlineIds) {
      const target = resolveNextQueueTarget(queueIndex, queue, "all", isShuffle, offlineIds);
      if (!target) {
        showInfoToast("Không có bài hát đã tải xuống khác trong hàng đợi");
        return;
      }
      setQueueIndex(target.nextIndex);
      loadAndPlay(target.song);
      return;
    }

    let nextIdx = queueIndex + 1;
    if (isShuffle) {
      if (queue.length > 1) {
        nextIdx = Math.floor(Math.random() * queue.length);
        if (nextIdx === queueIndex) {
          nextIdx = (queueIndex + 1) % queue.length;
        }
      } else {
        nextIdx = 0;
      }
    } else if (nextIdx >= queue.length) {
      nextIdx = 0;
    }

    setQueueIndex(nextIdx);
    loadAndPlay(queue[nextIdx]);
  };

  const prevSong = () => {
    cancelCrossfadeAndPreload();
    if (!decksRef.current || queue.length === 0) return;

    const activeAudio = decksRef.current[activeDeckRef.current].audio;
    if (activeAudio.currentTime > 3) {
      activeAudio.currentTime = 0;
      return;
    }

    if (!isOnlineRef.current) {
      for (let step = 1; step <= queue.length; step++) {
        const idx = (queueIndex - step + queue.length) % queue.length;
        const vid = ((queue[idx] as any)?.videoId || queue[idx]?.id || "").trim();
        if (downloadedMapRef.current[vid]) {
          setQueueIndex(idx);
          loadAndPlay(queue[idx]);
          return;
        }
      }
      showInfoToast("Không có bài hát đã tải xuống trước đó trong hàng đợi");
      return;
    }

    let prevIdx = queueIndex - 1;
    if (prevIdx < 0) {
      prevIdx = queue.length - 1;
    }
    setQueueIndex(prevIdx);
    loadAndPlay(queue[prevIdx]);
  };

  const seek = useCallback(
    (timeSec: number) => {
      if (!decksRef.current) return;
      const activeAudio = decksRef.current[activeDeckRef.current].audio;

      if (crossfadeRef.current.active) {
        cancelCrossfade();
      }

      activeAudio.currentTime = timeSec;
      activeAudio.volume = getMasterGain();

      const dur = activeAudio.duration;
      const cfSec = getEffectiveCrossfadeSec();
      if (Number.isFinite(dur) && (dur - timeSec > cfSec + PRELOAD_LEAD_SECONDS + 1 || dur - timeSec <= 0.4)) {
        clearStandbyPreload();
      }

      if (settingsRef.current.discordRpcEnabled && currentSongRef.current) {
        if (discordSeekTimerRef.current !== null) {
          window.clearTimeout(discordSeekTimerRef.current);
        }
        discordSeekTimerRef.current = window.setTimeout(() => {
          syncDiscordPresenceNow();
        }, 500);
      }
    },
    [cancelCrossfade, clearStandbyPreload, getEffectiveCrossfadeSec, getMasterGain, syncDiscordPresenceNow]
  );

  const setVolume = (vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    volumeRef.current = clamped;
    isMutedRef.current = clamped === 0;
    setVolumeState(clamped);
    setIsMuted(clamped === 0);

    if (!decksRef.current) return;

    if (crossfadeRef.current.active) {
      const cf = crossfadeRef.current;
      const progress = cf.durationMs > 0 ? cf.elapsedMs / cf.durationMs : 0;
      applyCrossfadeVolumes(progress);

      if (settingsRef.current.pauseWhenMuted) {
        const outgoing = decksRef.current[cf.outgoingDeckId];
        const incoming = decksRef.current[cf.incomingDeckId];
        if (clamped === 0 && !cf.paused) {
          pausedByMuteRef.current = true;
          cf.paused = true;
          cf.lastFrameMs = null;
          outgoing.audio.pause();
          incoming.audio.pause();
          setIsPlaying(false);
        } else if (clamped > 0 && pausedByMuteRef.current && cf.paused) {
          pausedByMuteRef.current = false;
          cf.paused = false;
          cf.lastFrameMs = performance.now();
          outgoing.audio.play().catch(console.error);
          incoming.audio.play().catch(console.error);
          setIsPlaying(true);
        }
      }
      return;
    }

    const activeAudio = decksRef.current[activeDeckRef.current].audio;
    activeAudio.volume = getMasterGain();
    activeAudio.muted = clamped === 0;
    if (settingsRef.current.pauseWhenMuted) {
      if (clamped === 0 && !activeAudio.paused) {
        pausedByMuteRef.current = true;
        activeAudio.pause();
      } else if (clamped > 0 && pausedByMuteRef.current) {
        pausedByMuteRef.current = false;
        activeAudio.play().catch(console.error);
      }
    }
  };

  const toggleMute = () => {
    if (!decksRef.current) return;
    const newMuted = !isMuted;
    isMutedRef.current = newMuted;
    setIsMuted(newMuted);

    if (crossfadeRef.current.active) {
      const cf = crossfadeRef.current;
      const progress = cf.durationMs > 0 ? cf.elapsedMs / cf.durationMs : 0;
      applyCrossfadeVolumes(progress);

      if (settingsRef.current.pauseWhenMuted) {
        const outgoing = decksRef.current[cf.outgoingDeckId];
        const incoming = decksRef.current[cf.incomingDeckId];
        if (newMuted && !cf.paused) {
          pausedByMuteRef.current = true;
          cf.paused = true;
          cf.lastFrameMs = null;
          outgoing.audio.pause();
          incoming.audio.pause();
          setIsPlaying(false);
        } else if (!newMuted && pausedByMuteRef.current && cf.paused) {
          pausedByMuteRef.current = false;
          cf.paused = false;
          cf.lastFrameMs = performance.now();
          outgoing.audio.play().catch(console.error);
          incoming.audio.play().catch(console.error);
          setIsPlaying(true);
        }
      }
      return;
    }

    const activeAudio = decksRef.current[activeDeckRef.current].audio;
    activeAudio.muted = newMuted;
    activeAudio.volume = getMasterGain();
    if (settingsRef.current.pauseWhenMuted) {
      if (newMuted && !activeAudio.paused) {
        pausedByMuteRef.current = true;
        activeAudio.pause();
      } else if (!newMuted && pausedByMuteRef.current) {
        pausedByMuteRef.current = false;
        activeAudio.play().catch(console.error);
      }
    }
  };

  const toggleRepeat = () => {
    const modes: RepeatMode[] = ["off", "all", "one"];
    const nextMode = modes[(modes.indexOf(repeatMode) + 1) % modes.length];
    setRepeatMode(nextMode);
  };

  const toggleShuffle = () => {
    setIsShuffle(!isShuffle);
  };

  const toggleLikeCurrent = async () => {
    if (!currentSong || !window.mochyApi) return;
    const newLiked = await window.mochyApi.toggleLike(currentSong.id, currentSong);
    setIsLiked(newLiked);
    window.dispatchEvent(new CustomEvent("tay-likes-changed"));
  };

  const addToQueue = (song: Song) => {
    setQueue((prev) => [...prev, song]);
  };

  const resumePlayback = async () => {
    if (resumeData?.song) {
      const targetTime = resumeData.currentTime;
      await loadAndPlay(resumeData.song);
      if (targetTime > 0) {
        setTimeout(() => seek(targetTime), 300);
      }
    }
  };

  const openQuickSwitch = useCallback((song: Song, playlistId?: string | null) => {
    setQuickSwitchTarget({ song, playlistId });
  }, []);

  const closeQuickSwitch = useCallback(() => {
    setQuickSwitchTarget(null);
  }, []);

  const selectLyrics = useCallback(async (next: LyricsData) => {
    setLyricsData(next);
    const cur = currentSongRef.current;
    if (cur && window.mochyApi?.selectLyrics) {
      const cleanId = (cur.videoId || cur.id || "").trim();
      if (cleanId) {
        try {
          await window.mochyApi.selectLyrics(cleanId, next.lyrics, next.provider);
        } catch (err) {
          console.warn("[Lyrics] selectLyrics cache failed:", err);
        }
      }
    }
  }, []);

  const replaceSongVersion = useCallback(
    async (
      oldSongId: string,
      rawNewSong: Song,
      playlistId?: string | null,
      autoPlay = true
    ) => {
      const targetId = ((rawNewSong as any)?.videoId || rawNewSong?.id || "").trim();
      if (!isValidTrackId(targetId)) {
        throw new Error(`Invalid replacement trackId: "${targetId}"`);
      }
      const newSong: Song = {
        ...rawNewSong,
        id: targetId,
        videoId: targetId,
      };
      const effectivePlaylistId = playlistId ?? activePlaylistIdRef.current;

      if (window.mochyApi) {
        await window.mochyApi.upsertSong(newSong);
        if (effectivePlaylistId) {
          try {
            await window.mochyApi.replacePlaylistSong(effectivePlaylistId, oldSongId, newSong);
          } catch (err) {
            console.warn("[PlayerContext] replacePlaylistSong warning:", err);
          }
        }
        try {
          const wasLiked = await window.mochyApi.isLiked(oldSongId);
          if (wasLiked) {
            await window.mochyApi.setLiked(newSong.id, true, newSong);
          }
        } catch (err) {
          console.warn("[PlayerContext] preserve liked warning:", err);
        }
      }

      setQueue((prev) => prev.map((s) => (s.id === oldSongId ? newSong : s)));
      setLastSwitchedVersion({
        oldId: oldSongId,
        newSong,
        playlistId: effectivePlaylistId,
        ts: Date.now(),
      });

      if (autoPlay || currentSongRef.current?.id === oldSongId) {
        await loadAndPlay(newSong);
      }
    },
    [loadAndPlay]
  );

  const togglePlayRef = useRef<() => void>(() => {});
  const nextSongRef = useRef<() => void>(() => {});
  const prevSongRef = useRef<() => void>(() => {});
  togglePlayRef.current = togglePlay;
  nextSongRef.current = nextSong;
  prevSongRef.current = prevSong;

  const toggleFloatingLyrics = useCallback(async (forceVisible?: boolean) => {
    const api = window.mochyApi;
    if (!api?.toggleFloatingLyrics) return;
    try {
      const next = await api.toggleFloatingLyrics(forceVisible);
      setFloatingLyricsState(next);
      lastFloatingSyncKeyRef.current = "";
    } catch (err) {
      console.warn("[FloatingLyrics] Toggle failed:", err);
    }
  }, []);

  const setFloatingLyricsLock = useCallback(async (locked: boolean) => {
    const api = window.mochyApi;
    if (!api?.setFloatingLyricsLock) return;
    try {
      const next = await api.setFloatingLyricsLock(locked);
      setFloatingLyricsState(next);
    } catch (err) {
      console.warn("[FloatingLyrics] Set lock failed:", err);
    }
  }, []);

  useEffect(() => {
    const api = window.mochyApi;
    if (!api) return;
    api.getFloatingLyricsState?.().then(setFloatingLyricsState).catch(() => {});
    const unlistenWindow = api.onFloatingLyricsWindowState?.((st) => {
      setFloatingLyricsState(st);
      if (st.visible) {
        lastFloatingSyncKeyRef.current = "";
      }
    });
    const unlistenControl = api.onFloatingLyricsControl?.((action) => {
      if (action === "toggle-play") {
        togglePlayRef.current();
      } else if (action === "next") {
        nextSongRef.current();
      } else if (action === "prev") {
        prevSongRef.current();
      } else if (action === "close") {
        void toggleFloatingLyrics(false);
      }
    });
    return () => {
      unlistenWindow?.();
      unlistenControl?.();
    };
  }, [toggleFloatingLyrics]);

  useEffect(() => {
    const api = window.mochyApi;
    if (!api?.syncFloatingLyrics) return;

    const readOffsetForSong = (song: Song | null): number => {
      if (!song) return 0;
      const vid = (song.videoId || song.id || "").trim();
      if (!vid) return 0;
      try {
        const raw = localStorage.getItem(`tay_music_lyric_offset:${vid}`);
        if (!raw) return 0;
        const parsed = parseFloat(raw);
        return Number.isFinite(parsed) ? parsed : 0;
      } catch {
        return 0;
      }
    };

    const pushSnapshot = () => {
      const song = currentSong;
      const lines = lyricsData?.parsed?.lines ?? [];
      const synced = Boolean(lyricsData?.parsed?.isSynced && lines.length > 0);
      let currentLine = "";
      let nextLine = "";

      if (song) {
        if (synced) {
          const curSec = audioRef.current?.currentTime ?? 0;
          const offsetSec = readOffsetForSong(song);
          const effectiveMs = (curSec + 1.0 + offsetSec) * 1000;
          let low = 0;
          let high = lines.length - 1;
          let idx = -1;
          while (low <= high) {
            const mid = (low + high) >>> 1;
            if (lines[mid].time <= effectiveMs) {
              idx = mid;
              low = mid + 1;
            } else {
              high = mid - 1;
            }
          }
          if (idx >= 0) {
            currentLine = lines[idx].text || "";
            nextLine = lines[idx + 1]?.text || "";
          } else {
            currentLine = lines[0]?.text || song.title;
            nextLine = lines[1]?.text || "";
          }
        } else {
          currentLine = song.title;
          nextLine = song.artists?.map((a) => a.name).join(", ") || "Tày Music";
        }
      } else {
        currentLine = "Tày Music";
        nextLine = "Chọn bài hát để hiện lời nổi";
      }

      const payload = {
        currentLine,
        nextLine,
        songTitle: song?.title || "",
        songArtist: song?.artists?.map((a) => a.name).join(", ") || "",
        isPlaying,
        hasSong: Boolean(song),
        fontFamily: settings.lyricsFontFamily,
        fontSize: settings.lyricsFontSize,
        inactiveOpacity: settings.lyricsInactiveOpacity,
        activeGlow: settings.lyricsActiveGlow,
        accentHex: accentColor.hex,
      };
      const serialized = JSON.stringify(payload);
      if (serialized === lastFloatingSyncKeyRef.current) return;
      lastFloatingSyncKeyRef.current = serialized;
      void api.syncFloatingLyrics(payload).catch(() => {});
    };

    pushSnapshot();
    if (!floatingLyricsState.visible) return;
    const timer = window.setInterval(pushSnapshot, 180);
    return () => window.clearInterval(timer);
  }, [
    floatingLyricsState.visible,
    currentSong,
    lyricsData,
    isPlaying,
    settings.lyricsFontFamily,
    settings.lyricsFontSize,
    settings.lyricsInactiveOpacity,
    settings.lyricsActiveGlow,
    accentColor.hex,
  ]);

  const previewPlaylistTransition = useCallback(
    async (
      playlistId: string,
      fromSong: Song,
      toSong: Song,
      draft: PlaylistTransition,
      _playlistSongs?: Song[]
    ) => {
      const fromId = ((fromSong as any)?.videoId || fromSong?.id || "").trim();
      const toId = ((toSong as any)?.videoId || toSong?.id || "").trim();
      if (!isValidTrackId(fromId) || !isValidTrackId(toId)) return;

      const cleanFrom: Song = { ...fromSong, id: fromId, videoId: fromId };
      const cleanTo: Song = { ...toSong, id: toId, videoId: toId };
      const normalizedDraft: PlaylistTransition = {
        ...draft,
        playlistId,
        fromTrackId: fromId,
        toTrackId: toId,
      };

      previewTransitionRef.current = normalizedDraft;
      startingPreviewRef.current = true;
      try {
        setActivePlaylistId(playlistId);
        activePlaylistIdRef.current = playlistId;
        if (repeatModeRef.current === "one") {
          setRepeatMode("off");
          repeatModeRef.current = "off";
        }
        if (isShuffleRef.current) {
          setIsShuffle(false);
          isShuffleRef.current = false;
        }
        const previewQueue = [cleanFrom, cleanTo];
        queueRef.current = previewQueue;
        queueIndexRef.current = 0;
        setQueue(previewQueue);
        setQueueIndex(0);

        await loadAndPlay(cleanFrom);
      } finally {
        startingPreviewRef.current = false;
      }

      // Wait briefly for metadata so we can seek cleanly to 5 seconds before fade-out start
      let activeAudio = decksRef.current?.[activeDeckRef.current]?.audio;
      for (let i = 0; i < 40; i++) {
        if (currentSongRef.current?.id !== fromId) return;
        activeAudio = decksRef.current?.[activeDeckRef.current]?.audio;
        if (activeAudio && Number.isFinite(activeAudio.duration) && activeAudio.duration > 4) {
          break;
        }
        await new Promise((r) => setTimeout(r, 120));
      }

      if (!activeAudio || currentSongRef.current?.id !== fromId) return;
      const dur =
        Number.isFinite(activeAudio.duration) && activeAudio.duration > 0
          ? activeAudio.duration
          : cleanFrom.duration || 180;
      const seekSec = Math.max(0, dur - normalizedDraft.fadeOutBeforeEndSec - 5);
      activeAudio.currentTime = seekSec;
      clearStandbyPreload();
      preloadNextTrackOnStandby(fromId);
      showInfoToast(
        `Đang nghe thử chuyển bài sang "${cleanTo.title}" (${normalizedDraft.curve})`
      );
    },
    [clearStandbyPreload, loadAndPlay, preloadNextTrackOnStandby, showInfoToast]
  );

  const contextValue = useMemo<PlayerContextType>(
    () => ({
      audioRef,
      activeDeck,
      isCrossfading,
      currentSong,
      isPlaying,
      duration,
      volume,
      isMuted,
      queue,
      queueIndex,
      repeatMode,
      isShuffle,
      isLiked,
      isLoadingStream,
      isFetchingAutoplay,
      lyricsData,
      isLyricsOpen,
      isQueueOpen,
      rightDrawerTab,
      isFullscreenPlayerOpen,
      fullscreenTab,
      settings,
      error,
      youtubeAuthToast,
      infoToast,
      isOnline,
      downloadedMap,
      downloadProgressMap,
      discordStatus,
      accentColor,
      streamInfo,
      resumeData,
      quickSwitchTarget,
      lastSwitchedVersion,
      activePlaylistId,
      audioFx,
      floatingLyricsState,
      outputDevices,
      defaultOutputLabel,
      selectedOutputDeviceId,
      selectedOutputDeviceLabel,
      selectedOutputDeviceKind,
      outputPermissionError,
      isRefreshingOutputs,

      getCurrentTime,
      setOutputDevice,
      refreshOutputDevices,
      getAnalyserNode,
      getSpectrumAnalyser,
      getChannelAnalysers,
      setTempAudioBypass,
      updateAudioFx,
      applyEqPreset,
      resetAudioFx,
      toggleFloatingLyrics,
      setFloatingLyricsLock,
      previewPlaylistTransition,
      playSong,
      resumePlayback,
      togglePlay,
      nextSong,
      prevSong,
      seek,
      setVolume,
      toggleMute,
      toggleRepeat,
      toggleShuffle,
      toggleLikeCurrent,
      setIsLyricsOpen,
      setIsQueueOpen,
      setRightDrawerTab,
      toggleRightDrawer,
      setIsFullscreenPlayerOpen,
      setFullscreenTab,
      updateSettings,
      addToQueue,
      setActivePlaylistId,
      openQuickSwitch,
      closeQuickSwitch,
      dismissYoutubeAuthToast,
      resetBotCircuitBreaker,
      showInfoToast,
      dismissInfoToast,
      refreshDownloadedTracks,
      downloadTrack,
      cancelDownload,
      deleteDownloadedTrack,
      selectLyrics,
      replaceSongVersion,
    }),
    [
      activeDeck,
      isCrossfading,
      currentSong,
      isPlaying,
      duration,
      volume,
      isMuted,
      queue,
      queueIndex,
      repeatMode,
      isShuffle,
      isLiked,
      isLoadingStream,
      isFetchingAutoplay,
      lyricsData,
      isLyricsOpen,
      isQueueOpen,
      rightDrawerTab,
      isFullscreenPlayerOpen,
      fullscreenTab,
      settings,
      error,
      youtubeAuthToast,
      infoToast,
      isOnline,
      downloadedMap,
      downloadProgressMap,
      discordStatus,
      accentColor,
      streamInfo,
      resumeData,
      quickSwitchTarget,
      lastSwitchedVersion,
      activePlaylistId,
      audioFx,
      floatingLyricsState,
      outputDevices,
      defaultOutputLabel,
      selectedOutputDeviceId,
      selectedOutputDeviceLabel,
      selectedOutputDeviceKind,
      outputPermissionError,
      isRefreshingOutputs,
      getCurrentTime,
      setOutputDevice,
      refreshOutputDevices,
      getAnalyserNode,
      getSpectrumAnalyser,
      getChannelAnalysers,
      setTempAudioBypass,
      updateAudioFx,
      applyEqPreset,
      resetAudioFx,
      toggleFloatingLyrics,
      setFloatingLyricsLock,
      previewPlaylistTransition,
      seek,
      setIsLyricsOpen,
      setIsQueueOpen,
      toggleRightDrawer,
      updateSettings,
      openQuickSwitch,
      closeQuickSwitch,
      dismissYoutubeAuthToast,
      resetBotCircuitBreaker,
      showInfoToast,
      dismissInfoToast,
      refreshDownloadedTracks,
      downloadTrack,
      cancelDownload,
      deleteDownloadedTrack,
      selectLyrics,
      replaceSongVersion,
    ]
  );

  return (
    <PlayerContext.Provider value={contextValue}>
      {children}
    </PlayerContext.Provider>
  );
};

export const usePlayer = (): PlayerContextType => {
  const context = useContext(PlayerContext);
  if (!context) {
    throw new Error("usePlayer must be used within a PlayerProvider");
  }
  return context;
};
