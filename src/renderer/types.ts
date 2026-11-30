// src/renderer/types.ts

import type { ImportResult, ParsedImport } from "../core/importer/types.ts";

export function isValidTrackId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  const trimmed = id.trim();
  if (!trimmed || trimmed === "undefined") return false;
  if (trimmed.length === 11) return true;
  if (/^sc:\d{4,}$/.test(trimmed)) return true;
  return /^local:[a-f0-9]{12,40}$/.test(trimmed);
}

export function getSourceBadge(cand: any): { label: string; cls: string } {
  if (
    cand?.source === "local" ||
    (typeof cand?.id === "string" && cand.id.startsWith("local:"))
  ) {
    return {
      label: "LOCAL",
      cls: "bg-emerald-500/15 text-emerald-300 border-emerald-400/35",
    };
  }
  if (
    cand?.source === "soundcloud" ||
    (typeof cand?.id === "string" && cand.id.startsWith("sc:"))
  ) {
    return {
      label: "SC",
      cls: "bg-[#f97316]/15 text-[#fb923c] border-[#f97316]/40",
    };
  }
  if (cand?.source === "yt_video" || cand?.isVideoSong) {
    return {
      label: "YT VIDEO",
      cls: "bg-[#2589f5]/15 text-[#38bdf8] border-[#2589f5]/40",
    };
  }
  return {
    label: "YT MUSIC",
    cls: "bg-[#00ff9d]/10 text-[#00ff9d] border-[#00ff9d]/35",
  };
}

export interface Artist {
  name: string;
  id?: string | null;
}

export interface Song {
  id: string;
  videoId?: string;
  title: string;
  artists: Artist[];
  duration?: number | null;
  durationText?: string | null;
  thumbnail?: string | null;
  album?: { name: string; id?: string | null } | null;
  explicit?: boolean;
  source?: string | null;
  isAutoplay?: boolean;
  autoplayVibe?: string;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string | null;
  thumbnailUrl?: string | null;
  songCount?: number;
  isEditable?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface HistoryItem {
  id: number;
  songId: string;
  timestamp: number;
  playTime: number;
  song?: Song;
}

export interface LyricsLine {
  time: number; // in milliseconds
  text: string;
  words?: { text: string; startTime: number; endTime: number }[] | null;
}

export interface LyricsData {
  provider: string;
  lyrics: string;
  parsed: {
    lines: LyricsLine[];
    isSynced: boolean;
    raw: string;
  };
}

export interface StreamInfo {
  bitrate?: number;
  mimeType?: string;
  client?: string;
  codec?: string;
  badgeText: string;
}

export interface YouTubeAccountInfo {
  loggedIn: boolean;
  accountName?: string | null;
  email?: string | null;
  channelHandle?: string | null;
  photoUrl?: string | null;
  visitorData?: string | null;
  updatedAt: number;
}

export interface DiscordRpcStatus {
  connected: boolean;
  configured: boolean;
}

export interface DiscordPresencePayload {
  title: string;
  artist: string;
  thumbnailUrl?: string | null;
  durationSecs?: number | null;
  currentTimeSecs?: number | null;
  isPlaying: boolean;
  videoId?: string | null;
}

export type RepeatMode = "off" | "all" | "one";
export type ActiveView = "home" | "search" | "library" | "playlist-detail" | "online-playlist" | "lyrics";

export type SearchFilterType = "all" | "songs" | "videos" | "playlists";

export interface OnlinePlaylistItem {
  id: string;
  browseId: string;
  title: string;
  author?: string | null;
  songCountText?: string | null;
  thumbnail?: string | null;
  shareLink: string;
}

export interface MultiSearchResponse {
  filter: SearchFilterType;
  topResults: Array<Record<string, any>>;
  songs: Song[];
  videos: Song[];
  playlists: OnlinePlaylistItem[];
  continuation?: string | null;
}

export interface OnlinePlaylistDetail {
  id: string;
  browseId: string;
  title: string;
  author?: string | null;
  description?: string | null;
  thumbnail?: string | null;
  songCount: number;
  songCountText?: string | null;
  totalDurationSec: number;
  songs: Song[];
  shareLink: string;
}

export interface DownloadedTrack {
  videoId: string;
  title: string;
  artist: string;
  duration?: number | null;
  fileName: string;
  filePath?: string | null;
  mimeType: string;
  coverFile?: string | null;
  lyricsFile?: string | null;
  fileSize: number;
  downloadedAt: number;
  localStreamUrl: string;
  localCoverUrl?: string | null;
  sourceThumbnail?: string | null;
}

export interface DownloadProgressEvent {
  videoId: string;
  percent: number;
  status:
    | "queued"
    | "preparing_ffmpeg"
    | "downloading"
    | "converting"
    | "completed"
    | "cancelled"
    | "error";
  message?: string | null;
  error?: string | null;
}

export interface StorageInfo {
  downloadsDir: string;
  totalBytes: number;
  trackCount: number;
}

export interface BackupImportResult {
  songsRestored: number;
  likedRestored: number;
  playlistsRestored: number;
  frontendSettings?: Record<string, any> | null;
}

export type TransitionCurveType = "equal-power" | "slow-lofi" | "fast-cut" | "linear";

export interface PlaylistTransition {
  playlistId: string;
  fromTrackId: string;
  toTrackId: string;
  fadeOutBeforeEndSec: number;
  entryOffsetSec: number;
  overlapSec: number;
  curve: TransitionCurveType;
  updatedAt?: number;
}

export interface RewrapTrackStat {
  songId: string;
  title: string;
  artists: Artist[];
  thumbnailUrl?: string | null;
  playCount: number;
  listenSecs: number;
}

export interface RewrapArtistStat {
  name: string;
  playCount: number;
  listenSecs: number;
}

export interface RewrapSample {
  title: string;
  artist: string;
  listenSecs: number;
}

export interface RewrapStats {
  totalListenSecs: number;
  totalPlays: number;
  uniqueSongs: number;
  topTracks: RewrapTrackStat[];
  topArtists: RewrapArtistStat[];
  samples: RewrapSample[];
}

export interface FloatingLyricsWindowState {
  visible: boolean;
  locked: boolean;
}

export interface FloatingLyricsPayload {
  currentLine: string;
  nextLine: string;
  songTitle: string;
  songArtist: string;
  isPlaying: boolean;
  hasSong: boolean;
  fontFamily: "sans" | "serif" | "rounded" | "mono";
  fontSize: number;
  inactiveOpacity: number;
  activeGlow: boolean;
  accentHex?: string | null;
}

export interface AudioFileAnalysis {
  filePath: string;
  fileName: string;
  codec: string;
  bitrateKbps: number;
  sampleRateHz: number;
  channels: number;
  bitDepth?: number | null;
  durationSec: number;
  fileSizeBytes: number;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  cutoffHz: number;
  verdict: "authentic" | "upscaled" | "borderline" | string;
  verdictDetail: string;
  spectrogramCols: number;
  spectrogramRows: number;
  spectrogramB64: string;
}

export interface MochyApi {
  // YouTube API
  search: (query: string, filter?: SearchFilterType) => Promise<MultiSearchResponse>;
  searchSongs: (query: string) => Promise<Song[]>;
  getOnlinePlaylist: (browseId: string) => Promise<OnlinePlaylistDetail>;
  getStream: (videoId: string, quality?: string) => Promise<any>;
  getLyrics: (title: string, artist?: string, duration?: number, videoId?: string, offlineOnly?: boolean) => Promise<LyricsData | null>;
  getLyricsSources: (
    title: string,
    artist?: string,
    duration?: number,
    videoId?: string,
    includeLocal?: boolean
  ) => Promise<LyricsData[]>;
  selectLyrics: (videoId: string, lyrics: string, provider: string) => Promise<boolean>;
  getYouTubePlaylist?: (playlistId: string) => Promise<any>;

  // DB - Songs & Liked
  upsertSong: (song: any) => Promise<boolean>;
  getSong: (id: string) => Promise<any>;
  isLiked: (songId: string) => Promise<boolean>;
  setLiked: (songId: string, liked: boolean, metadata?: any) => Promise<boolean>;
  toggleLike: (songId: string, metadata?: any) => Promise<boolean>;
  getLikedSongs: () => Promise<any[]>;

  // DB - History
  addHistory: (songId: string, playTimeSec?: number, metadata?: any) => Promise<boolean>;
  getHistory: (limit?: number, offset?: number) => Promise<any[]>;
  clearHistory: () => Promise<boolean>;

  // DB - Playlists
  createPlaylist: (name: string, description?: string, thumbnailUrl?: string) => Promise<Playlist>;
  getPlaylists: () => Promise<Playlist[]>;
  getPlaylist: (id: string) => Promise<Playlist | null>;
  deletePlaylist: (id: string) => Promise<boolean>;
  addSongToPlaylist: (playlistId: string, songId: string, metadata?: any) => Promise<boolean>;
  removeSongFromPlaylist: (playlistId: string, songId: string) => Promise<boolean>;
  getPlaylistSongs: (playlistId: string) => Promise<any[]>;
  replacePlaylistSong: (playlistId: string, oldSongId: string, newSong: any) => Promise<boolean>;

  // Fix Match / Track Candidates
  getTrackCandidates: (query: { title: string; artist: string; duration?: number | null }) => Promise<any[]>;

  // DB - Lyrics
  getCachedLyrics: (songId: string) => Promise<any>;
  cacheLyrics: (songId: string, lyrics: string, provider: string) => Promise<boolean>;

  // Spotify Importer & Auto-Sync
  spotifyOpenLogin: () => Promise<any>;
  spotifyGetAccount: () => Promise<any>;
  spotifyLogout: () => Promise<boolean>;
  spotifyParseLink: (url: string) => Promise<any>;
  spotifyGetUserPlaylists: () => Promise<any[]>;
  spotifyImportParsed: (parsed: any) => Promise<ImportResult>;
  spotifyImportRemote: (remote: any) => Promise<ImportResult>;
  spotifyCancelImport: () => Promise<boolean>;
  spotifyGetAutoSync: () => Promise<{ enabled: boolean; playlistIds: string[] }>;
  spotifySetAutoSync: (enabled: boolean, playlistIds?: string[]) => Promise<boolean>;
  onSpotifyProgress: (callback: (progress: any) => void) => () => void;

  // Universal Multi-Platform & Local File Importer
  universalParseLink: (url: string) => Promise<ParsedImport>;
  universalImportParsed: (parsed: ParsedImport) => Promise<ImportResult>;
  pickLocalAudioFiles: () => Promise<string[]>;
  pickLocalAudioFolder: () => Promise<string | null>;
  importLocalAudioPaths: (paths: string[], playlistName?: string | null) => Promise<ImportResult>;

  // YouTube Auth (Anti-Bot WebView2 Cookie Session)
  youtubeOpenLogin: () => Promise<YouTubeAccountInfo | null>;
  youtubeGetAccount: () => Promise<YouTubeAccountInfo | null>;
  youtubeLogout: () => Promise<boolean>;
  onYouTubeAuthChanged: (callback: (account: YouTubeAccountInfo | null) => void) => () => void;

  // Discord Rich Presence (Local IPC)
  updateDiscordPresence: (payload: DiscordPresencePayload) => Promise<DiscordRpcStatus>;
  clearDiscordPresence: () => Promise<DiscordRpcStatus>;
  getDiscordRpcStatus: () => Promise<DiscordRpcStatus>;
  onDiscordStatusChanged: (callback: (status: DiscordRpcStatus) => void) => () => void;

  // Offline Downloader, Local Stream, Storage & Backup/Restore
  downloadTrack: (params: {
    videoId: string;
    title: string;
    artist: string;
    thumbnailUrl?: string | null;
    duration?: number | null;
    lyricsLrc?: string | null;
    quality?: string | null;
  }) => Promise<DownloadedTrack | null>;
  cancelDownload: (videoId: string) => Promise<boolean>;
  deleteDownloadedTrack: (videoId: string) => Promise<boolean>;
  getDownloadedTracks: () => Promise<DownloadedTrack[]>;
  getLocalPlayback: (videoId: string) => Promise<any>;
  onDownloadProgress: (callback: (progress: DownloadProgressEvent) => void) => () => void;
  getStorageInfo: () => Promise<StorageInfo>;
  pickDownloadsFolder: () => Promise<string | null>;
  openDownloadsFolder: () => Promise<void>;
  changeDownloadsDir: (newDir: string, migrateExisting: boolean) => Promise<StorageInfo>;
  exportUserDataBackup: (frontendSettings?: Record<string, any> | null) => Promise<string | null>;
  importUserDataBackup: () => Promise<BackupImportResult | null>;

  // Per-Pair Playlist Transitions, Rewrap Stats, PNG Export & Desktop Floating Lyrics
  getPlaylistTransitions: (playlistId: string) => Promise<PlaylistTransition[]>;
  upsertPlaylistTransition: (transition: PlaylistTransition) => Promise<PlaylistTransition>;
  deletePlaylistTransition: (
    playlistId: string,
    fromTrackId: string,
    toTrackId: string
  ) => Promise<boolean>;
  getRewrapStats: () => Promise<RewrapStats>;
  savePngBase64: (defaultFileName: string, base64Png: string) => Promise<string | null>;
  getFloatingLyricsState: () => Promise<FloatingLyricsWindowState>;
  toggleFloatingLyrics: (forceVisible?: boolean) => Promise<FloatingLyricsWindowState>;
  setFloatingLyricsLock: (locked: boolean) => Promise<FloatingLyricsWindowState>;
  syncFloatingLyrics: (payload: FloatingLyricsPayload) => Promise<void>;
  getFloatingLyricsSnapshot: () => Promise<FloatingLyricsPayload | null>;
  floatingLyricsControl: (action: string) => Promise<void>;
  onFloatingLyricsWindowState: (
    callback: (state: FloatingLyricsWindowState) => void
  ) => () => void;
  onFloatingLyricsControl: (callback: (action: string) => void) => () => void;

  // Sound File Analyzer (Spectrogram + Cutoff Inspection)
  analyzeTrackAudio: (params: {
    songId?: string | null;
    filePath?: string | null;
  }) => Promise<AudioFileAnalysis>;
  pickAndAnalyzeAudioFile: () => Promise<AudioFileAnalysis | null>;
  openWindowsSoundMixer: () => Promise<void>;
}

declare global {
  interface Window {
    mochyApi: MochyApi;
  }
}
