// src/renderer/api/tauriBridge.ts

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  isValidTrackId,
  type DiscordPresencePayload,
  type MochyApi,
  type SearchFilterType,
} from "../types.ts";

export const tauriMochyApi: MochyApi = {
  // YouTube API
  search: (query: string, filter?: SearchFilterType) =>
    invoke("youtube_search", { query, filter: filter ?? "all" }),
  searchSongs: (query: string) => invoke("youtube_search_songs", { query }),
  getOnlinePlaylist: (browseId: string) =>
    invoke("get_online_playlist", { browseId }),
  getStream: (rawVideoId: any, quality?: string) => {
    let videoId = "";
    if (typeof rawVideoId === "string") {
      videoId = rawVideoId.trim();
    } else if (rawVideoId && typeof rawVideoId === "object") {
      videoId = (rawVideoId.videoId || rawVideoId.id || "").trim();
    }
    if (!isValidTrackId(videoId)) {
      console.warn("[TauriBridge] Blocked getStream with invalid trackId:", rawVideoId);
      return Promise.reject(new Error(`Invalid trackId: "${rawVideoId}"`));
    }
    return invoke("youtube_get_stream", { videoId, quality });
  },
  getLyrics: (title: string, artist?: string, duration?: number, videoId?: string, offlineOnly?: boolean) =>
    invoke("youtube_get_lyrics", { title, artist, duration, videoId, offlineOnly }),
  getLyricsSources: (
    title: string,
    artist?: string,
    duration?: number,
    videoId?: string,
    includeLocal?: boolean
  ) =>
    invoke("youtube_get_lyrics_sources", {
      title,
      artist,
      duration,
      videoId,
      includeLocal,
    }),
  selectLyrics: (videoId: string, lyrics: string, provider: string) =>
    invoke("youtube_select_lyrics", { videoId, lyrics, provider }),
  getYouTubePlaylist: (playlistId: string) => invoke("youtube_get_playlist", { playlistId }),

  // Database API - Song & Liked
  upsertSong: (song: any) => invoke("db_upsert_song", { song }),
  getSong: (id: string) => invoke("db_get_song", { id }),
  setLiked: (songId: string, liked: boolean, metadata?: any) =>
    invoke("db_set_liked", { songId, liked, metadata }),
  toggleLike: (songId: string, metadata?: any) =>
    invoke("db_toggle_like", { songId, metadata }),
  isLiked: (songId: string) => invoke("db_is_liked", { songId }),
  getLikedSongs: () => invoke("db_get_liked_songs"),

  // Database API - History
  addHistory: (songId: string, playTimeSec?: number, metadata?: any) =>
    invoke("db_add_history", { songId, playTimeSec, metadata }),
  getHistory: (limit?: number, offset?: number) =>
    invoke("db_get_history", { limit, offset }),
  clearHistory: () => invoke("db_clear_history"),

  // Database API - Playlists
  createPlaylist: (name: string, description?: string, thumbnailUrl?: string) =>
    invoke("db_create_playlist", { name, description, thumbnailUrl }),
  getPlaylists: () => invoke("db_get_playlists"),
  getPlaylist: (id: string) => invoke("db_get_playlist", { id }),
  deletePlaylist: (id: string) => invoke("db_delete_playlist", { id }),
  addSongToPlaylist: (playlistId: string, songId: string, metadata?: any) =>
    invoke("db_add_song_to_playlist", { playlistId, songId, metadata }),
  removeSongFromPlaylist: (playlistId: string, songId: string) =>
    invoke("db_remove_song_from_playlist", { playlistId, songId }),
  getPlaylistSongs: (playlistId: string) =>
    invoke("db_get_playlist_songs", { playlistId }),
  replacePlaylistSong: (playlistId: string, oldSongId: string, newSong: any) =>
    invoke("db_replace_playlist_song", { playlistId, oldSongId, newSong }),

  // Fix Match / Track Candidates
  getTrackCandidates: (query: { title: string; artist: string; duration?: number | null }) =>
    invoke("youtube_get_track_candidates", { query }),

  // Database API - Lyrics Cache
  getCachedLyrics: (songId: string) => invoke("db_get_cached_lyrics", { songId }),
  cacheLyrics: (songId: string, lyrics: string, provider: string) =>
    invoke("db_cache_lyrics", { songId, lyrics, provider }),

  // Spotify Importer & Auto-Sync
  spotifyOpenLogin: () => invoke("spotify_open_login"),
  spotifyGetAccount: () => invoke("spotify_get_account"),
  spotifyLogout: () => invoke("spotify_logout"),
  spotifyParseLink: (url: string) => invoke("spotify_parse_link", { url }),
  spotifyGetUserPlaylists: () => invoke("spotify_get_user_playlists"),
  spotifyImportParsed: (parsed: any) => invoke("spotify_import_parsed", { parsed }),
  spotifyImportRemote: (remote: any) => invoke("spotify_import_remote", { remote }),
  spotifyCancelImport: () => invoke("spotify_cancel_import"),
  spotifyGetAutoSync: () => invoke("spotify_get_auto_sync"),
  spotifySetAutoSync: (enabled: boolean, playlistIds?: string[]) =>
    invoke("spotify_set_auto_sync", { enabled, playlistIds }),
  universalParseLink: (url: string) => invoke("universal_parse_link", { url }),
  universalImportParsed: (parsed: any) => invoke("universal_import_parsed", { parsed }),
  pickLocalAudioFiles: () => invoke("pick_local_audio_files"),
  pickLocalAudioFolder: () => invoke("pick_local_audio_folder"),
  importLocalAudioPaths: (paths: string[], playlistName?: string | null) =>
    invoke("import_local_audio_paths", { paths, playlistName: playlistName ?? null }),
  onSpotifyProgress: (callback: (progress: any) => void) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("spotify:importProgress", (event) => {
      callback(event.payload);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },

  // YouTube Auth (Anti-Bot WebView2 Cookie Session)
  youtubeOpenLogin: () => invoke("youtube_open_login"),
  youtubeGetAccount: () => invoke("youtube_get_account"),
  youtubeLogout: () => invoke("youtube_logout"),
  onYouTubeAuthChanged: (callback) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("youtube:authChanged", (event) => {
      callback((event.payload as any) ?? null);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },

  // Discord Rich Presence (Local IPC)
  updateDiscordPresence: (payload: DiscordPresencePayload) =>
    invoke("update_discord_presence", {
      title: payload.title,
      artist: payload.artist,
      thumbnailUrl: payload.thumbnailUrl ?? null,
      durationSecs: payload.durationSecs ?? null,
      currentTimeSecs: payload.currentTimeSecs ?? null,
      isPlaying: payload.isPlaying,
      videoId: payload.videoId ?? null,
    }),
  clearDiscordPresence: () => invoke("clear_discord_presence"),
  getDiscordRpcStatus: () => invoke("get_discord_rpc_status"),
  onDiscordStatusChanged: (callback) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("discord:statusChanged", (event) => {
      if (event.payload) {
        callback(event.payload as any);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },

  // Offline Downloader, Local Stream, Storage & Backup/Restore
  downloadTrack: (params) =>
    invoke("download_track", {
      videoId: params.videoId,
      title: params.title,
      artist: params.artist,
      thumbnailUrl: params.thumbnailUrl ?? null,
      duration: params.duration ?? null,
      lyricsLrc: params.lyricsLrc ?? null,
      quality: params.quality ?? "HIGH",
    }),
  cancelDownload: (videoId: string) => invoke("cancel_download", { videoId }),
  deleteDownloadedTrack: (videoId: string) => invoke("delete_downloaded_track", { videoId }),
  getDownloadedTracks: () => invoke("get_downloaded_tracks"),
  getLocalPlayback: (videoId: string) => invoke("get_local_playback", { videoId }),
  onDownloadProgress: (callback) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("download-progress", (event) => {
      if (event.payload) {
        callback(event.payload as any);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },
  getStorageInfo: () => invoke("get_storage_info"),
  pickDownloadsFolder: () => invoke("pick_downloads_folder"),
  openDownloadsFolder: () => invoke("open_downloads_folder"),
  changeDownloadsDir: (newDir: string, migrateExisting: boolean) =>
    invoke("change_downloads_dir", { newDir, migrateExisting }),
  exportUserDataBackup: (frontendSettings?: Record<string, any> | null) =>
    invoke("export_user_data_backup", { frontendSettings: frontendSettings ?? null }),
  importUserDataBackup: () => invoke("import_user_data_backup"),

  // Per-Pair Playlist Transitions, Rewrap Stats, PNG Export & Desktop Floating Lyrics
  getPlaylistTransitions: (playlistId: string) =>
    invoke("db_get_playlist_transitions", { playlistId }),
  upsertPlaylistTransition: (transition) =>
    invoke("db_upsert_playlist_transition", { transition }),
  deletePlaylistTransition: (playlistId: string, fromTrackId: string, toTrackId: string) =>
    invoke("db_delete_playlist_transition", { playlistId, fromTrackId, toTrackId }),
  getRewrapStats: () => invoke("db_get_rewrap_stats"),
  savePngBase64: (defaultFileName: string, base64Png: string) =>
    invoke("save_png_base64", { defaultFileName, base64Png }),
  getFloatingLyricsState: () => invoke("get_floating_lyrics_state"),
  toggleFloatingLyrics: (forceVisible?: boolean) =>
    invoke("toggle_floating_lyrics", { forceVisible: forceVisible ?? null }),
  setFloatingLyricsLock: (locked: boolean) =>
    invoke("set_floating_lyrics_lock", { locked }),
  syncFloatingLyrics: (payload) => invoke("sync_floating_lyrics", { payload }),
  getFloatingLyricsSnapshot: () => invoke("get_floating_lyrics_snapshot"),
  floatingLyricsControl: (action: string) => invoke("floating_lyrics_control", { action }),
  onFloatingLyricsWindowState: (callback) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("floating-lyrics:windowState", (event) => {
      if (event.payload) {
        callback(event.payload as any);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },
  onFloatingLyricsControl: (callback) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    listen("floating-lyrics:control", (event) => {
      if (typeof event.payload === "string") {
        callback(event.payload);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  },
  analyzeTrackAudio: (params) =>
    invoke("analyze_track_audio", {
      songId: params.songId ?? null,
      filePath: params.filePath ?? null,
    }),
  pickAndAnalyzeAudioFile: () => invoke("pick_and_analyze_audio_file"),
  openWindowsSoundMixer: () => invoke("open_windows_sound_mixer"),
};

export function initMochyApiBridge(): void {
  if (typeof window !== "undefined" && !window.mochyApi) {
    window.mochyApi = tauriMochyApi;
  }
}
