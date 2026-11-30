// src/renderer/views/SearchView.tsx

import React, { useState, useRef } from "react";
import {
  Search,
  X,
  Loader2,
  Music,
  Headphones,
  Flame,
  Disc3,
  Globe,
  Coffee,
  Radio,
  Sparkles,
  Moon,
  Zap,
  Mic,
  Gamepad2,
  Play,
  ListVideo,
  Video,
  Layers,
  ChevronRight,
} from "lucide-react";
import {
  isValidTrackId,
  type MultiSearchResponse,
  type OnlinePlaylistItem,
  type SearchFilterType,
  type Song,
} from "../types.ts";
import { SongRow } from "../components/SongRow.tsx";
import { TrackThumbnail } from "../components/TrackThumbnail.tsx";
import { usePlayer } from "../context/PlayerContext.tsx";

interface SearchViewProps {
  onAddToPlaylist: (song: Song) => void;
  onOpenOnlinePlaylist: (playlist: OnlinePlaylistItem) => void;
  sidebarExpanded?: boolean;
}

interface MoodCard {
  id: string;
  label: string;
  subtitle: string;
  query: string;
  gradient: string;
  icon: React.ReactNode;
}

const FILTER_CHIPS: Array<{ id: SearchFilterType; label: string; icon: React.ReactNode }> = [
  { id: "all", label: "Tất cả", icon: <Layers className="w-3.5 h-3.5" /> },
  { id: "songs", label: "Bài hát", icon: <Music className="w-3.5 h-3.5" /> },
  { id: "videos", label: "Video / Mix dài", icon: <Video className="w-3.5 h-3.5" /> },
  { id: "playlists", label: "Playlist", icon: <ListVideo className="w-3.5 h-3.5" /> },
];

const MOOD_MOMENTS: MoodCard[] = [
  {
    id: "chill",
    label: "Chill & Lofi",
    subtitle: "Nhạc thư giãn nhẹ nhàng",
    query: "Lofi Chill Việt",
    gradient: "from-[#1e2d3b] via-[#17212b] to-[#11151b]",
    icon: <Coffee className="w-5 h-5 text-sky-300" />,
  },
  {
    id: "vpop",
    label: "V-Pop Thịnh Hành",
    subtitle: "Bảng xếp hạng Việt Nam",
    query: "V-Pop Thịnh Hành 2026",
    gradient: "from-[#3a1f28] via-[#27161c] to-[#141115]",
    icon: <Flame className="w-5 h-5 text-rose-300" />,
  },
  {
    id: "remix",
    label: "Remix & DJ",
    subtitle: "Sôi động, Vinahouse, Club Mix",
    query: "Nhạc Trẻ Remix DJ",
    gradient: "from-[#2f233b] via-[#201929] to-[#131218]",
    icon: <Disc3 className="w-5 h-5 text-violet-300" />,
  },
  {
    id: "cjk",
    label: "Nhạc Trung",
    subtitle: "Cổ phong, Ballad & Douyin Remix",
    query: "Nhạc Hoa Remix Douyin",
    gradient: "from-[#3b281c] via-[#281c15] to-[#151211]",
    icon: <Sparkles className="w-5 h-5 text-amber-300" />,
  },
  {
    id: "indie",
    label: "Indie Việt",
    subtitle: "Giai điệu mộc mạc tự sự",
    query: "Indie Việt hay nhất",
    gradient: "from-[#1c332d] via-[#152420] to-[#101614]",
    icon: <Headphones className="w-5 h-5 text-emerald-300" />,
  },
  {
    id: "acoustic",
    label: "Acoustic Cafe",
    subtitle: "Guitar & Piano êm dịu",
    query: "Acoustic Nhẹ Nhàng",
    gradient: "from-[#332c1d] via-[#231f16] to-[#141310]",
    icon: <Music className="w-5 h-5 text-yellow-200" />,
  },
  {
    id: "usuk",
    label: "US-UK Top Hits",
    subtitle: "Pop, R&B quốc tế chọn lọc",
    query: "US-UK Pop Hits",
    gradient: "from-[#1d283d] via-[#161e2c] to-[#101319]",
    icon: <Globe className="w-5 h-5 text-blue-300" />,
  },
  {
    id: "ballad",
    label: "Ballad Việt",
    subtitle: "Những bản tình ca sâu lắng",
    query: "Ballad Việt buồn",
    gradient: "from-[#2c2533] via-[#1e1a24] to-[#121116]",
    icon: <Radio className="w-5 h-5 text-pink-300" />,
  },
  {
    id: "focus",
    label: "Focus & Study",
    subtitle: "Tập trung làm việc sâu",
    query: "Study Beats Instrumental",
    gradient: "from-[#1b2c30] via-[#142023] to-[#101416]",
    icon: <Zap className="w-5 h-5 text-teal-300" />,
  },
  {
    id: "rap",
    label: "Rap Việt",
    subtitle: "Hip-Hop & Melodic Rap",
    query: "Rap Việt",
    gradient: "from-[#36221f] via-[#261816] to-[#141111]",
    icon: <Mic className="w-5 h-5 text-orange-300" />,
  },
  {
    id: "gaming",
    label: "Gaming & EDM",
    subtitle: "Năng lượng cao cho chiến game",
    query: "EDM Gaming Hits",
    gradient: "from-[#1d2638] via-[#161c28] to-[#101218]",
    icon: <Gamepad2 className="w-5 h-5 text-indigo-300" />,
  },
  {
    id: "latenight",
    label: "Đêm Muộn",
    subtitle: "Giai điệu nhẹ cho giấc ngủ",
    query: "Nhạc Chill Đêm Khuya",
    gradient: "from-[#222230] via-[#181822] to-[#101015]",
    icon: <Moon className="w-5 h-5 text-slate-300" />,
  },
];

// Session snapshot & cache so returning from OnlinePlaylistView keeps SearchView intact
const searchCache = new Map<string, MultiSearchResponse>();
let lastSearchSnapshot: {
  query: string;
  filter: SearchFilterType;
  response: MultiSearchResponse | null;
} = {
  query: "",
  filter: "all",
  response: null,
};

function sanitizeTracks(list: Song[] | undefined): Song[] {
  return (list || []).filter((s) => {
    const id = (s as any)?.videoId || s?.id;
    return isValidTrackId(id);
  });
}

const PlaylistCard: React.FC<{
  playlist: OnlinePlaylistItem;
  compact?: boolean;
  onClick: () => void;
}> = ({ playlist, compact = false, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`group text-left rounded-2xl border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.09] hover:border-white/[0.18] p-3 transition-all cursor-pointer flex flex-col ${
      compact ? "w-[178px] flex-shrink-0" : "w-full"
    }`}
  >
    <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-white/[0.06] border border-white/[0.08] mb-2.5">
      <TrackThumbnail
        src={playlist.thumbnail}
        alt={playlist.title}
        iconSize="md"
        className="w-full h-full object-cover"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-end p-2.5">
        <span className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center shadow-lg transform translate-y-1 group-hover:translate-y-0 transition-transform">
          <ChevronRight className="w-4 h-4 ml-0.5" />
        </span>
      </div>
      <span className="absolute top-2 left-2 rounded-full bg-black/55 backdrop-blur-md border border-white/15 px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-white/90">
        Playlist
      </span>
    </div>
    <p className="text-[13px] font-semibold text-white truncate">{playlist.title}</p>
    <p className="text-[11.5px] text-white/55 truncate mt-0.5">
      {[playlist.author, playlist.songCountText].filter(Boolean).join(" • ") || "YouTube Music Playlist"}
    </p>
  </button>
);

export const SearchView: React.FC<SearchViewProps> = ({
  onAddToPlaylist,
  onOpenOnlinePlaylist,
  sidebarExpanded = false,
}) => {
  const { playSong } = usePlayer();
  const [query, setQuery] = useState(lastSearchSnapshot.query);
  const [activeFilter, setActiveFilter] = useState<SearchFilterType>(lastSearchSnapshot.filter);
  const [response, setResponse] = useState<MultiSearchResponse | null>(lastSearchSnapshot.response);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(Boolean(lastSearchSnapshot.response));
  const searchTimeoutRef = useRef<any>(null);
  const reqSeqRef = useRef(0);

  const performSearch = async (searchTerm: string, filter: SearchFilterType) => {
    const trimmed = searchTerm.trim();
    if (!trimmed || !window.mochyApi) return;

    const cacheKey = `${filter}::${trimmed.toLowerCase()}`;
    const cached = searchCache.get(cacheKey);
    if (cached) {
      setResponse(cached);
      setHasSearched(true);
      lastSearchSnapshot = { query: searchTerm, filter, response: cached };
      return;
    }

    const reqId = ++reqSeqRef.current;
    setLoading(true);
    setHasSearched(true);
    try {
      const raw = await window.mochyApi.search(trimmed, filter);
      if (reqSeqRef.current !== reqId) return;

      const normalized: MultiSearchResponse = {
        filter: raw?.filter || filter,
        topResults: Array.isArray(raw?.topResults) ? raw.topResults : [],
        songs: sanitizeTracks(raw?.songs),
        videos: sanitizeTracks(raw?.videos),
        playlists: Array.isArray(raw?.playlists) ? raw.playlists : [],
        continuation: raw?.continuation ?? null,
      };
      searchCache.set(cacheKey, normalized);
      setResponse(normalized);
      lastSearchSnapshot = { query: searchTerm, filter, response: normalized };
    } catch (err) {
      if (reqSeqRef.current !== reqId) return;
      console.error("Search failed:", err);
      const empty: MultiSearchResponse = {
        filter,
        topResults: [],
        songs: [],
        videos: [],
        playlists: [],
      };
      setResponse(empty);
    } finally {
      if (reqSeqRef.current === reqId) {
        setLoading(false);
      }
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    if (val.trim().length >= 2) {
      searchTimeoutRef.current = setTimeout(() => {
        performSearch(val, activeFilter);
      }, 500);
    } else if (val.trim().length === 0) {
      reqSeqRef.current += 1;
      setResponse(null);
      setHasSearched(false);
      lastSearchSnapshot = { query: "", filter: activeFilter, response: null };
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    performSearch(query, activeFilter);
  };

  const handleFilterClick = (nextFilter: SearchFilterType) => {
    setActiveFilter(nextFilter);
    lastSearchSnapshot.filter = nextFilter;
    if (query.trim().length >= 2) {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
      performSearch(query, nextFilter);
    }
  };

  const handleMoodClick = (mood: MoodCard) => {
    setQuery(mood.query);
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    performSearch(mood.query, activeFilter);
  };

  const handleClear = () => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    reqSeqRef.current += 1;
    setQuery("");
    setResponse(null);
    setHasSearched(false);
    lastSearchSnapshot = { query: "", filter: activeFilter, response: null };
  };

  const padClass = sidebarExpanded ? "pl-[288px] pr-8" : "pl-[96px] pr-8";

  const topResults = response?.topResults ?? [];
  const songs = response?.songs ?? [];
  const videos = response?.videos ?? [];
  const playlists = response?.playlists ?? [];

  const totalCount =
    (activeFilter === "all"
      ? topResults.length + songs.length + videos.length + playlists.length
      : activeFilter === "songs"
        ? songs.length
        : activeFilter === "videos"
          ? videos.length
          : playlists.length);

  return (
    <div
      className={`flex-1 overflow-y-auto pt-20 pb-10 space-y-6 select-none font-sans bg-[#0a0a0c] text-[#f5f5f7] transition-[padding] duration-[350ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${padClass}`}
    >
      {/* Page Title, Pill Search Input & Frosted Filter Chips */}
      <div className="space-y-3.5">
        <h1 className="text-3xl font-bold text-white tracking-tight">Search</h1>

        <form onSubmit={handleSubmit} className="relative max-w-xl">
          <div className="relative flex items-center bg-white/[0.08] border border-white/[0.10] focus-within:bg-white/[0.12] focus-within:border-white/[0.22] rounded-full transition-all px-4 shadow-sm">
            <Search className="w-4 h-4 text-white/50 mr-3 flex-shrink-0" />
            <input
              type="text"
              value={query}
              onChange={handleInputChange}
              placeholder="Tìm bài hát, video mix dài, nghệ sĩ hoặc playlist cộng đồng..."
              autoFocus
              className="w-full h-11 bg-transparent text-sm text-white placeholder-white/40 focus:outline-none pr-8"
            />
            {query && (
              <button
                type="button"
                onClick={handleClear}
                aria-label="Xóa từ khóa"
                className="p-1.5 rounded-full text-white/50 hover:text-white hover:bg-white/[0.10] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>

        {/* Frosted Filter Chips Row */}
        <div className="flex flex-wrap items-center gap-2">
          {FILTER_CHIPS.map((chip) => {
            const active = activeFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => handleFilterClick(chip.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold backdrop-blur-xl border transition-all cursor-pointer ${
                  active
                    ? "bg-white text-black border-white shadow-sm"
                    : "bg-white/[0.06] text-white/75 border-white/[0.10] hover:bg-white/[0.12] hover:text-white"
                }`}
              >
                {chip.icon}
                <span>{chip.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Moods & Moments Grid (Idle) */}
      {!hasSearched && (
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-white tracking-tight">Moods &amp; moments</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
            {MOOD_MOMENTS.map((mood) => (
              <button
                type="button"
                key={mood.id}
                onClick={() => handleMoodClick(mood)}
                className={`group relative overflow-hidden rounded-2xl p-4 h-28 bg-gradient-to-br ${mood.gradient} border border-white/[0.08] hover:border-white/[0.22] text-left flex flex-col justify-between transition-all hover:scale-[1.01] active:scale-[0.99] cursor-pointer shadow-lg`}
              >
                <div className="flex items-center justify-between">
                  <span className="w-9 h-9 rounded-full bg-white/[0.10] backdrop-blur-md flex items-center justify-center">
                    {mood.icon}
                  </span>
                  <span className="text-[10px] font-medium text-white/45 group-hover:text-white/75 transition-colors">
                    Khám phá
                  </span>
                </div>

                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{mood.label}</p>
                  <p className="text-xs text-white/55 truncate mt-0.5">{mood.subtitle}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Search Loading */}
      {loading && (
        <div className="flex items-center justify-center py-20 gap-3 text-sm text-white/65">
          <Loader2 className="w-5 h-5 animate-spin text-white" />
          <span>Đang tìm kiếm trên YouTube Music...</span>
        </div>
      )}

      {/* Empty Search Result */}
      {!loading && hasSearched && totalCount === 0 && (
        <div className="text-center py-20 text-white/45">
          <Music className="w-10 h-10 mx-auto mb-3 opacity-35" />
          <p className="text-sm font-semibold text-white/75">Không tìm thấy kết quả phù hợp</p>
          <p className="text-xs text-white/45 mt-1">Thử đổi tab bộ lọc hoặc tìm từ khóa khác</p>
        </div>
      )}

      {/* ALL TAB (Grouped Results) */}
      {!loading && activeFilter === "all" && totalCount > 0 && (
        <div className="space-y-8">
          {/* Top Results */}
          {topResults.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-bold text-white">Kết quả hàng đầu</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {topResults.map((item, idx) => {
                  const isPl = item?.kind === "playlist";
                  if (isPl) {
                    const pl = item as OnlinePlaylistItem;
                    return (
                      <button
                        key={`top-pl-${pl.id}-${idx}`}
                        type="button"
                        onClick={() => onOpenOnlinePlaylist(pl)}
                        className="group flex items-center gap-4 p-4 rounded-2xl border border-white/[0.10] bg-white/[0.05] hover:bg-white/[0.10] transition-all text-left cursor-pointer"
                      >
                        <TrackThumbnail
                          src={pl.thumbnail}
                          alt={pl.title}
                          iconSize="md"
                          className="w-16 h-16 rounded-xl bg-white/[0.08] flex-shrink-0 border border-white/[0.10]"
                        />
                        <div className="min-w-0 flex-1">
                          <span className="inline-block text-[10px] font-semibold uppercase tracking-wider text-sky-300 mb-0.5">
                            Playlist Online
                          </span>
                          <p className="text-sm font-bold text-white truncate">{pl.title}</p>
                          <p className="text-xs text-white/55 truncate mt-0.5">
                            {[pl.author, pl.songCountText].filter(Boolean).join(" • ") || "Mở danh sách phát"}
                          </p>
                        </div>
                        <ChevronRight className="w-5 h-5 text-white/40 group-hover:text-white transition-colors" />
                      </button>
                    );
                  }

                  const song = item as Song;
                  if (!isValidTrackId(song?.videoId || song?.id)) return null;
                  return (
                    <button
                      key={`top-song-${song.id}-${idx}`}
                      type="button"
                      onClick={() => playSong(song, songs.length > 0 ? [song, ...songs] : [song])}
                      className="group flex items-center gap-4 p-4 rounded-2xl border border-white/[0.10] bg-white/[0.05] hover:bg-white/[0.10] transition-all text-left cursor-pointer"
                    >
                      <div className="relative w-16 h-16 flex-shrink-0">
                        <TrackThumbnail
                          src={song.thumbnail}
                          videoId={song.videoId || song.id}
                          alt={song.title}
                          iconSize="md"
                          className="w-16 h-16 rounded-xl bg-white/[0.08] border border-white/[0.10]"
                        />
                        <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Play className="w-6 h-6 text-white fill-white" />
                        </div>
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="inline-block text-[10px] font-semibold uppercase tracking-wider text-emerald-300 mb-0.5">
                          {(song as any).isVideoSong || song.source === "yt_video" ? "Video hàng đầu" : "Bài hát hàng đầu"}
                        </span>
                        <p className="text-sm font-bold text-white truncate">{song.title}</p>
                        <p className="text-xs text-white/55 truncate mt-0.5">
                          {[song.artists?.map((a) => a.name).join(", "), song.durationText]
                            .filter(Boolean)
                            .join(" • ")}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Community Playlists Row */}
          {playlists.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white">Playlist cộng đồng</h2>
                <button
                  type="button"
                  onClick={() => handleFilterClick("playlists")}
                  className="text-xs font-medium text-white/55 hover:text-white transition-colors cursor-pointer"
                >
                  Xem tất cả →
                </button>
              </div>
              <div className="flex gap-3.5 overflow-x-auto pb-2">
                {playlists.map((pl) => (
                  <PlaylistCard
                    key={pl.id}
                    playlist={pl}
                    compact
                    onClick={() => onOpenOnlinePlaylist(pl)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Songs Section */}
          {songs.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between pb-1">
                <h2 className="text-base font-bold text-white">Bài hát</h2>
                <span className="text-xs text-white/45">{songs.length} bài hát</span>
              </div>
              <div className="space-y-1">
                {songs.map((song, idx) => (
                  <SongRow
                    key={`all-song-${song.id}-${idx}`}
                    song={song}
                    index={idx}
                    playlistContext={songs}
                    onAddToPlaylist={onAddToPlaylist}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Videos & Long Mixes Section */}
          {videos.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between pb-1">
                <h2 className="text-base font-bold text-white">Video &amp; Mix dài</h2>
                <span className="text-xs text-white/45">{videos.length} video</span>
              </div>
              <div className="space-y-1">
                {videos.map((song, idx) => (
                  <SongRow
                    key={`all-vid-${song.id}-${idx}`}
                    song={song}
                    index={idx}
                    playlistContext={videos}
                    onAddToPlaylist={onAddToPlaylist}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* SONGS TAB */}
      {!loading && activeFilter === "songs" && songs.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between pb-1">
            <h2 className="text-base font-bold text-white">
              Bài hát cho &ldquo;{query}&rdquo;
            </h2>
            <span className="text-xs text-white/45">{songs.length} bài hát</span>
          </div>
          <div className="space-y-1">
            {songs.map((song, idx) => (
              <SongRow
                key={`songs-${song.id}-${idx}`}
                song={song}
                index={idx}
                playlistContext={songs}
                onAddToPlaylist={onAddToPlaylist}
              />
            ))}
          </div>
        </section>
      )}

      {/* VIDEOS / MIX DÀI TAB */}
      {!loading && activeFilter === "videos" && videos.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between pb-1">
            <h2 className="text-base font-bold text-white">
              Video &amp; Bản Mix dài cho &ldquo;{query}&rdquo;
            </h2>
            <span className="text-xs text-white/45">{videos.length} video</span>
          </div>
          <div className="space-y-1">
            {videos.map((song, idx) => (
              <SongRow
                key={`videos-${song.id}-${idx}`}
                song={song}
                index={idx}
                playlistContext={videos}
                onAddToPlaylist={onAddToPlaylist}
              />
            ))}
          </div>
        </section>
      )}

      {/* PLAYLISTS TAB */}
      {!loading && activeFilter === "playlists" && playlists.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between pb-1">
            <h2 className="text-base font-bold text-white">
              Playlist cộng đồng cho &ldquo;{query}&rdquo;
            </h2>
            <span className="text-xs text-white/45">{playlists.length} playlist</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
            {playlists.map((pl) => (
              <PlaylistCard
                key={pl.id}
                playlist={pl}
                onClick={() => onOpenOnlinePlaylist(pl)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
