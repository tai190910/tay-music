// src/renderer/views/OnlinePlaylistView.tsx

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Play,
  Shuffle,
  BookmarkPlus,
  BookmarkCheck,
  Search,
  Loader2,
  ListMusic,
  X,
} from "lucide-react";
import type { OnlinePlaylistDetail, OnlinePlaylistItem, Song } from "../types.ts";
import { SongRow } from "../components/SongRow.tsx";
import { TrackThumbnail } from "../components/TrackThumbnail.tsx";
import { usePlayer } from "../context/PlayerContext.tsx";
import { DEFAULT_COLOR, extractDominantColor, type ExtractedColor } from "../utils/colorExtractor.ts";

interface OnlinePlaylistViewProps {
  browseId: string;
  preview?: OnlinePlaylistItem | null;
  onBack: () => void;
  onAddToPlaylist: (song: Song) => void;
  onSavedToLibrary: () => void;
  onOpenSavedPlaylist: (localPlaylistId: string) => void;
  sidebarExpanded?: boolean;
}

function formatTotalDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return "";
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${Math.max(1, mins)} phút`;
}

export const OnlinePlaylistView: React.FC<OnlinePlaylistViewProps> = ({
  browseId,
  preview,
  onBack,
  onAddToPlaylist,
  onSavedToLibrary,
  onOpenSavedPlaylist,
  sidebarExpanded = false,
}) => {
  const { playSong, isShuffle, toggleShuffle, showInfoToast } = usePlayer();

  const [detail, setDetail] = useState<OnlinePlaylistDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedPlaylistId, setSavedPlaylistId] = useState<string | null>(null);
  const [heroColor, setHeroColor] = useState<ExtractedColor>(DEFAULT_COLOR);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    setDetail(null);
    setSavedPlaylistId(null);
    setFilterQuery("");

    window.mochyApi
      ?.getOnlinePlaylist(browseId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setErrorMsg(err?.message || String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [browseId]);

  const coverUrl = detail?.thumbnail || preview?.thumbnail || null;

  useEffect(() => {
    let active = true;
    if (!coverUrl) {
      setHeroColor(DEFAULT_COLOR);
      return;
    }
    extractDominantColor(coverUrl).then((col) => {
      if (active) setHeroColor(col);
    });
    return () => {
      active = false;
    };
  }, [coverUrl]);

  const songs = detail?.songs ?? [];

  const filteredSongs = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter((s) => {
      const titleMatch = s.title?.toLowerCase().includes(q);
      const artistMatch = s.artists?.some((a) => a.name.toLowerCase().includes(q));
      return titleMatch || artistMatch;
    });
  }, [songs, filterQuery]);

  const handlePlayAll = () => {
    if (songs.length === 0) return;
    playSong(songs[0], songs);
  };

  const handleShufflePlay = () => {
    if (songs.length === 0) return;
    if (!isShuffle) toggleShuffle();
    const randomIdx = Math.floor(Math.random() * songs.length);
    playSong(songs[randomIdx], songs);
  };

  const handleSaveToLibrary = async () => {
    if (savedPlaylistId) {
      onOpenSavedPlaylist(savedPlaylistId);
      return;
    }
    if (!detail || songs.length === 0 || !window.mochyApi || saving) return;

    setSaving(true);
    try {
      const descParts = [
        detail.author ? `Nguồn: ${detail.author}` : "Playlist Online YouTube Music",
        detail.description || "",
      ].filter(Boolean);
      const created = await window.mochyApi.createPlaylist(
        detail.title,
        descParts.join(" — "),
        coverUrl ?? undefined,
      );

      for (const song of songs) {
        const vid = (song.videoId || song.id || "").trim();
        if (!vid) continue;
        await window.mochyApi.addSongToPlaylist(created.id, vid, song);
      }

      setSavedPlaylistId(created.id);
      onSavedToLibrary();
      window.dispatchEvent(
        new CustomEvent("tay-playlist-changed", { detail: { playlistId: created.id } }),
      );
      showInfoToast(`Đã lưu "${detail.title}" (${songs.length} bài hát) vào Thư viện`);
    } catch (err: any) {
      showInfoToast(`Không thể lưu playlist: ${err?.message || String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const padClass = sidebarExpanded ? "pl-[288px] pr-8" : "pl-[96px] pr-8";
  const displayTitle = detail?.title || preview?.title || "Playlist Online";
  const displayAuthor = detail?.author || preview?.author;
  const durationLabel = formatTotalDuration(detail?.totalDurationSec ?? 0);
  const summaryParts = [
    detail ? `${detail.songCount} bài hát` : preview?.songCountText,
    durationLabel || (!detail ? preview?.songCountText : null),
  ].filter(Boolean);
  const uniqueSummary = Array.from(new Set(summaryParts)).join(" • ");

  return (
    <div
      className={`relative flex-1 overflow-y-auto pt-20 pb-14 select-none font-sans bg-[#0a0a0c] text-[#f5f5f7] transition-[padding] duration-[350ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${padClass}`}
    >
      {/* Dynamic Frosted Backdrop Glow from Cover Art */}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[420px] opacity-40 blur-3xl transition-all duration-700"
        style={{
          background: `radial-gradient(ellipse at 35% 15%, rgba(${heroColor.rgbString}, 0.55), transparent 70%)`,
        }}
      />

      <div className="relative z-10 space-y-6">
        {/* Back Button */}
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.06] backdrop-blur-xl px-4 py-1.5 text-xs font-medium text-white/80 hover:bg-white/[0.12] hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quay lại Tìm kiếm</span>
          </button>
        </div>

        {/* Hero Header */}
        <div className="flex flex-col sm:flex-row gap-6 items-start sm:items-end rounded-3xl border border-white/[0.10] bg-white/[0.04] backdrop-blur-2xl p-6 shadow-2xl">
          <div className="w-44 h-44 sm:w-48 sm:h-48 rounded-2xl overflow-hidden bg-white/[0.08] border border-white/[0.12] flex-shrink-0 shadow-2xl">
            <TrackThumbnail
              src={coverUrl}
              alt={displayTitle}
              iconSize="lg"
              className="w-full h-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/15 px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-sky-300">
                <ListMusic className="w-3 h-3" />
                Playlist Online
              </span>
              {displayAuthor && (
                <span className="text-xs font-medium text-white/65 truncate">{displayAuthor}</span>
              )}
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight leading-tight line-clamp-2">
              {displayTitle}
            </h1>

            {uniqueSummary && (
              <p className="text-sm font-medium text-white/75">{uniqueSummary}</p>
            )}

            {detail?.description && (
              <p className="text-xs text-white/50 line-clamp-2 max-w-2xl">
                {detail.description}
              </p>
            )}

            {/* Action Cluster */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handlePlayAll}
                disabled={songs.length === 0 || loading}
                className="inline-flex items-center gap-2 rounded-full bg-white text-black hover:bg-white/90 disabled:opacity-40 px-5 py-2 text-xs font-bold transition-all cursor-pointer shadow-lg"
              >
                <Play className="w-3.5 h-3.5 fill-black" />
                <span>Phát</span>
              </button>

              <button
                type="button"
                onClick={handleShufflePlay}
                disabled={songs.length === 0 || loading}
                className="inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-40 px-4 py-2 text-xs font-semibold text-white transition-all cursor-pointer"
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>Trộn bài</span>
              </button>

              <button
                type="button"
                onClick={handleSaveToLibrary}
                disabled={songs.length === 0 || loading || saving}
                className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold transition-all cursor-pointer disabled:opacity-40 ${
                  savedPlaylistId
                    ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                    : "border-white/[0.14] bg-white/[0.08] hover:bg-white/[0.15] text-white"
                }`}
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedPlaylistId ? (
                  <BookmarkCheck className="w-3.5 h-3.5 text-emerald-300" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" />
                )}
                <span>
                  {saving
                    ? "Đang lưu..."
                    : savedPlaylistId
                      ? "Đã lưu • Mở Playlist"
                      : "Lưu vào Thư viện"}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Loading State */}
        {loading && (
          <div className="flex items-center justify-center py-20 gap-3 text-sm text-white/65">
            <Loader2 className="w-5 h-5 animate-spin text-white" />
            <span>Đang tải toàn bộ danh sách bài hát từ Playlist...</span>
          </div>
        )}

        {/* Error State */}
        {!loading && errorMsg && (
          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-center text-sm text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* Quick Filter Bar + Track List */}
        {!loading && !errorMsg && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-white/75">
                Danh sách bài hát ({filteredSongs.length}
                {filterQuery.trim() ? ` / ${songs.length}` : ""})
              </h2>

              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Tìm nhanh trong playlist..."
                  className="w-full h-9 rounded-full border border-white/[0.10] bg-white/[0.06] backdrop-blur-xl pl-9 pr-8 text-xs text-white placeholder-white/40 focus:outline-none focus:border-white/[0.25] focus:bg-white/[0.10] transition-colors"
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery("")}
                    aria-label="Xóa lọc"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/45 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {filteredSongs.length === 0 ? (
              <div className="py-12 text-center text-xs text-white/45">
                Không có bài hát nào khớp với &ldquo;{filterQuery}&rdquo;
              </div>
            ) : (
              <div className="space-y-1">
                {filteredSongs.map((song, idx) => (
                  <SongRow
                    key={`${song.id}-${idx}`}
                    song={song}
                    index={idx}
                    playlistContext={filteredSongs}
                    onAddToPlaylist={onAddToPlaylist}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
