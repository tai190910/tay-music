// src/renderer/components/RewrapModal.tsx

import React, { useEffect, useMemo, useState } from "react";
import {
  X,
  Sparkles,
  Download,
  Music2,
  Clock,
  Disc3,
  Mic2,
  Check,
  Loader2,
} from "lucide-react";
import type { RewrapSample, RewrapStats } from "../types.ts";
import { TrackThumbnail } from "./TrackThumbnail.tsx";
import { usePlayer } from "../context/PlayerContext.tsx";

interface RewrapModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface VibeBucket {
  id: string;
  label: string;
  persona: string;
  color: string;
  weight: number;
  percent: number;
}

function classifyVibeBucket(sample: RewrapSample): string {
  const hay = `${sample.title} ${sample.artist}`.toLowerCase();
  if (/[\u4e00-\u9fff]/.test(`${sample.title} ${sample.artist}`) || /c-pop|nhạc hoa|douyin|tiktok trung/i.test(hay)) {
    return "cpop";
  }
  if (/\b(lofi|lo-fi|chill|acoustic|nightcore)\b|nhẹ nhàng|cà phê|chill/i.test(hay)) {
    return "lofi";
  }
  if (/\b(remix|dj|vinahouse|phonk|bass|edm|mashup|vip)\b/i.test(hay)) {
    return "remix";
  }
  if (/\b(ballad|sad)\b|buồn|sầu|tâm trạng|cô đơn|khóc/i.test(hay)) {
    return "ballad";
  }
  return "vpop";
}

function computeVibeBreakdown(samples: RewrapSample[]): {
  buckets: VibeBucket[];
  dominant: VibeBucket;
} {
  const defs: Omit<VibeBucket, "weight" | "percent">[] = [
    {
      id: "lofi",
      label: "Lofi / Chill",
      persona: "Tín đồ Lofi Đêm Khuya",
      color: "#38bdf8",
    },
    {
      id: "ballad",
      label: "Ballad / Tâm trạng",
      persona: "Người hệ Ballad Tâm Trạng",
      color: "#a78bfa",
    },
    {
      id: "remix",
      label: "Remix / Phonk",
      persona: "Dân chơi Remix & Bass",
      color: "#fb7185",
    },
    {
      id: "cpop",
      label: "Nhạc Hoa / C-Pop",
      persona: "Tín đồ Nhạc Hoa / C-Pop",
      color: "#facc15",
    },
    {
      id: "vpop",
      label: "V-Pop / Tổng hợp",
      persona: "Người nghe Đa Sắc",
      color: "#34d399",
    },
  ];

  const sums: Record<string, number> = {
    lofi: 0,
    ballad: 0,
    remix: 0,
    cpop: 0,
    vpop: 0,
  };

  for (const s of samples) {
    const key = classifyVibeBucket(s);
    sums[key] += Math.max(30, s.listenSecs || 0);
  }

  const totalWeight = Object.values(sums).reduce((a, b) => a + b, 0);
  const buckets: VibeBucket[] = defs
    .map((d) => ({
      ...d,
      weight: sums[d.id],
      percent: totalWeight > 0 ? Math.round((sums[d.id] / totalWeight) * 100) : 0,
    }))
    .sort((a, b) => b.weight - a.weight);

  return {
    buckets,
    dominant: buckets[0],
  };
}

function formatTotalListen(secs: number): { main: string; sub: string } {
  const safe = Math.max(0, Math.floor(secs));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours > 0) {
    return { main: `${hours} giờ ${mins} phút`, sub: `${Math.round(safe / 60)} phút tổng cộng` };
  }
  return { main: `${mins} phút`, sub: `${safe} giây đã lắng nghe` };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

export const RewrapModal: React.FC<RewrapModalProps> = ({ isOpen, onClose }) => {
  const { accentColor } = usePlayer();
  const [stats, setStats] = useState<RewrapStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setExportFeedback(null);
    setLoading(true);
    window.mochyApi
      ?.getRewrapStats?.()
      .then((res) => setStats(res))
      .catch((err) => {
        console.warn("[Rewrap] Failed to load stats:", err);
        setStats(null);
      })
      .finally(() => setLoading(false));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const vibe = useMemo(
    () => computeVibeBreakdown(stats?.samples ?? []),
    [stats?.samples]
  );

  if (!isOpen) return null;

  const listenText = formatTotalListen(stats?.totalListenSecs ?? 0);
  const topArtist = stats?.topArtists?.[0] ?? null;

  const handleExportPng = async () => {
    if (!stats || isExporting) return;
    setIsExporting(true);
    setExportFeedback(null);

    try {
      const W = 1080;
      const H = 1350;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D unavailable");

      // Background radial + linear gradient
      ctx.fillStyle = "#0b0d14";
      ctx.fillRect(0, 0, W, H);

      const [r, g, b] = accentColor.rgb;
      const glow1 = ctx.createRadialGradient(220, 200, 30, 220, 200, 650);
      glow1.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.42)`);
      glow1.addColorStop(1, "rgba(11, 13, 20, 0)");
      ctx.fillStyle = glow1;
      ctx.fillRect(0, 0, W, H);

      const glow2 = ctx.createRadialGradient(900, 1120, 20, 900, 1120, 560);
      glow2.addColorStop(0, "rgba(56, 189, 248, 0.24)");
      glow2.addColorStop(1, "rgba(11, 13, 20, 0)");
      ctx.fillStyle = glow2;
      ctx.fillRect(0, 0, W, H);

      // Outer glass card border
      drawRoundedRect(ctx, 48, 48, W - 96, H - 96, 42);
      ctx.fillStyle = "rgba(18, 20, 29, 0.78)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Header badge + Title
      ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
      drawRoundedRect(ctx, 92, 92, 270, 44, 22);
      ctx.fill();
      ctx.fillStyle = "#f472b6";
      ctx.font = "700 20px Inter, Segoe UI, sans-serif";
      ctx.fillText("TÀY MUSIC REWRAP", 118, 121);

      ctx.fillStyle = "#ffffff";
      ctx.font = "800 54px Inter, Segoe UI, sans-serif";
      ctx.fillText("Giai điệu của riêng bạn", 92, 206);

      ctx.fillStyle = "rgba(255, 255, 255, 0.65)";
      ctx.font = "500 24px Inter, Segoe UI, sans-serif";
      ctx.fillText(
        `Chân dung âm nhạc: ${vibe.dominant.persona}`,
        92,
        248
      );

      // 3 Summary Stat Boxes
      const cardY = 290;
      const cardW = 282;
      const cardH = 148;
      const statCards = [
        { label: "THỜI GIAN NGHE", val: listenText.main },
        { label: "LƯỢT PHÁT", val: `${stats.totalPlays} lượt` },
        { label: "BÀI HÁT ĐÃ NGHE", val: `${stats.uniqueSongs} bài` },
      ];
      statCards.forEach((c, idx) => {
        const x = 92 + idx * (cardW + 25);
        drawRoundedRect(ctx, x, cardY, cardW, cardH, 26);
        ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.10)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
        ctx.font = "700 17px Inter, Segoe UI, sans-serif";
        ctx.fillText(c.label, x + 24, cardY + 46);

        ctx.fillStyle = "#ffffff";
        ctx.font = "800 32px Inter, Segoe UI, sans-serif";
        ctx.fillText(truncateText(ctx, c.val, cardW - 44), x + 24, cardY + 104);
      });

      // Top Artist Spotlight
      drawRoundedRect(ctx, 92, 466, W - 184, 114, 26);
      ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.10)";
      ctx.stroke();

      ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
      ctx.font = "700 18px Inter, Segoe UI, sans-serif";
      ctx.fillText("NGHỆ SĨ NGHE NHIỀU NHẤT", 120, 506);

      ctx.fillStyle = "#ffffff";
      ctx.font = "800 34px Inter, Segoe UI, sans-serif";
      ctx.fillText(
        truncateText(ctx, topArtist ? topArtist.name : "Chưa có dữ liệu", W - 260),
        120,
        552
      );

      // Top 5 Favorite Tracks
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 26px Inter, Segoe UI, sans-serif";
      ctx.fillText("Top 5 bài hát yêu thích", 92, 636);

      const tracks = stats.topTracks.slice(0, 5);
      tracks.forEach((tr, idx) => {
        const y = 662 + idx * 88;
        drawRoundedRect(ctx, 92, y, W - 184, 74, 20);
        ctx.fillStyle = idx === 0 ? "rgba(250, 35, 59, 0.16)" : "rgba(255, 255, 255, 0.045)";
        ctx.fill();

        ctx.fillStyle = idx === 0 ? "#fb7185" : "rgba(255, 255, 255, 0.55)";
        ctx.font = "800 26px JetBrains Mono, monospace";
        ctx.fillText(`0${idx + 1}`, 118, y + 46);

        ctx.fillStyle = "#ffffff";
        ctx.font = "700 24px Inter, Segoe UI, sans-serif";
        ctx.fillText(truncateText(ctx, tr.title, 540), 178, y + 36);

        ctx.fillStyle = "rgba(255, 255, 255, 0.62)";
        ctx.font = "500 18px Inter, Segoe UI, sans-serif";
        const artistNames = tr.artists?.map((a) => a.name).join(", ") || "Nghệ sĩ chưa rõ";
        ctx.fillText(truncateText(ctx, artistNames, 540), 178, y + 60);

        ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
        ctx.font = "700 20px Inter, Segoe UI, sans-serif";
        const statTxt = `${tr.playCount} lượt`;
        const tw = ctx.measureText(statTxt).width;
        ctx.fillText(statTxt, W - 122 - tw, y + 45);
      });

      // Vibe Bar Breakdown
      const vibeY = 1132;
      ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
      ctx.font = "700 22px Inter, Segoe UI, sans-serif";
      ctx.fillText("Tỷ lệ gu nhạc nổi bật", 92, vibeY);

      let barX = 92;
      const barW = W - 184;
      const activeBuckets = vibe.buckets.filter((v) => v.percent > 0);
      if (activeBuckets.length > 0) {
        activeBuckets.forEach((bk) => {
          const segW = Math.max(8, (bk.percent / 100) * barW);
          ctx.fillStyle = bk.color;
          ctx.fillRect(barX, vibeY + 20, segW, 14);
          barX += segW;
        });
      } else {
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        ctx.fillRect(barX, vibeY + 20, barW, 14);
      }

      // Legend items (top 3)
      ctx.font = "600 18px Inter, Segoe UI, sans-serif";
      vibe.buckets.slice(0, 3).forEach((bk, idx) => {
        const lx = 92 + idx * 305;
        ctx.fillStyle = bk.color;
        ctx.beginPath();
        ctx.arc(lx + 7, vibeY + 62, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
        ctx.fillText(`${bk.label}: ${bk.percent}%`, lx + 22, vibeY + 68);
      });

      // Subtle Watermark at bottom
      ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
      ctx.font = "600 20px Inter, Segoe UI, sans-serif";
      const watermark = `Tày Music • ${new Date().getFullYear()}`;
      const wmW = ctx.measureText(watermark).width;
      ctx.fillText(watermark, W - 92 - wmW, H - 84);

      const dataUrl = canvas.toDataURL("image/png");
      if (window.mochyApi?.savePngBase64) {
        const saved = await window.mochyApi.savePngBase64("tay-music-rewrap.png", dataUrl);
        if (saved) {
          setExportFeedback(`Đã lưu ảnh Rewrap tại "${saved}"`);
        }
      } else {
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = "tay-music-rewrap.png";
        a.click();
        setExportFeedback("Đã tải ảnh tay-music-rewrap.png");
      }
    } catch (err: any) {
      setExportFeedback(typeof err === "string" ? err : err?.message || "Không thể xuất ảnh PNG");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 backdrop-blur-md p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Tày Music Rewrap"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[780px] max-h-[88vh] rounded-[26px] bg-[#13141c]/95 backdrop-blur-2xl border border-white/[0.12] shadow-[0_32px_90px_rgba(0,0,0,0.9)] overflow-hidden flex flex-col text-[#f5f5f7]"
      >
        {/* Top Gradient Wash */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-56 pointer-events-none opacity-45"
          style={{
            background: `radial-gradient(circle at 20% 20%, rgba(${accentColor.rgbString}, 0.55), transparent 68%)`,
          }}
        />

        {/* Header */}
        <div className="relative z-10 px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-rose-500/20 border border-rose-400/35 flex items-center justify-center text-rose-300">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-[18px] font-bold text-white">Tày Music Rewrap</h2>
              <p className="text-[12px] text-white/60">
                Thống kê gu nghe nhạc cục bộ hoàn toàn riêng tư trên máy bạn
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng Tày Music Rewrap"
            className="w-9 h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-white/75 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="relative z-10 flex-1 overflow-y-auto p-6 space-y-5">
          {loading ? (
            <div className="py-16 flex flex-col items-center gap-3 text-white/60 text-sm">
              <Loader2 className="w-6 h-6 animate-spin text-white" />
              <span>Đang tổng hợp dữ liệu nghe nhạc của bạn...</span>
            </div>
          ) : !stats || stats.totalPlays === 0 ? (
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.08] py-14 px-6 text-center space-y-2">
              <Music2 className="w-10 h-10 mx-auto text-white/40" />
              <div className="text-[15px] font-semibold text-white">
                Chưa có đủ lịch sử nghe nhạc
              </div>
              <p className="text-[12.5px] text-white/55 max-w-md mx-auto">
                Hãy phát thêm vài bài hát yêu thích trong Tày Music để mở khóa bảng tổng kết Rewrap cá nhân hóa.
              </p>
            </div>
          ) : (
            <>
              {/* Hero Summary Metrics */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-2xl bg-white/[0.05] border border-white/[0.09] p-4">
                  <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-white/55">
                    <Clock className="w-3.5 h-3.5 text-rose-300" />
                    <span>Tổng thời gian nghe</span>
                  </div>
                  <div className="text-[22px] font-extrabold text-white mt-2">
                    {listenText.main}
                  </div>
                  <div className="text-[11.5px] text-white/50 mt-0.5">{listenText.sub}</div>
                </div>

                <div className="rounded-2xl bg-white/[0.05] border border-white/[0.09] p-4">
                  <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-white/55">
                    <Disc3 className="w-3.5 h-3.5 text-sky-300" />
                    <span>Tổng lượt phát</span>
                  </div>
                  <div className="text-[22px] font-extrabold text-white mt-2 tabular-nums">
                    {stats.totalPlays} lượt
                  </div>
                  <div className="text-[11.5px] text-white/50 mt-0.5">
                    {stats.uniqueSongs} bài hát khác nhau
                  </div>
                </div>

                <div className="rounded-2xl bg-white/[0.05] border border-white/[0.09] p-4">
                  <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-white/55">
                    <Mic2 className="w-3.5 h-3.5 text-emerald-300" />
                    <span>Nghệ sĩ số 1</span>
                  </div>
                  <div className="text-[20px] font-extrabold text-white mt-2 truncate">
                    {topArtist ? topArtist.name : "Đa dạng"}
                  </div>
                  <div className="text-[11.5px] text-white/50 mt-0.5">
                    {topArtist
                      ? `${topArtist.playCount} lượt nghe`
                      : "Chưa đủ dữ liệu nghệ sĩ"}
                  </div>
                </div>
              </div>

              {/* Dominant Music Persona + Vibe Bars */}
              <div className="rounded-2xl bg-white/[0.04] border border-white/[0.08] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-white/50">
                      Vibe Chủ Đạo
                    </div>
                    <div className="text-[16px] font-bold text-white mt-0.5">
                      {vibe.dominant.persona}
                    </div>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-white/[0.08] border border-white/[0.10] text-[11.5px] font-semibold text-white">
                    {vibe.dominant.label} • {vibe.dominant.percent}%
                  </span>
                </div>

                <div className="h-2.5 rounded-full bg-white/[0.08] overflow-hidden flex">
                  {vibe.buckets
                    .filter((bk) => bk.percent > 0)
                    .map((bk) => (
                      <div
                        key={bk.id}
                        style={{ width: `${bk.percent}%`, backgroundColor: bk.color }}
                        title={`${bk.label}: ${bk.percent}%`}
                      />
                    ))}
                </div>

                <div className="flex flex-wrap gap-3 text-[11.5px] text-white/75">
                  {vibe.buckets
                    .filter((bk) => bk.percent > 0)
                    .map((bk) => (
                      <span key={bk.id} className="inline-flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: bk.color }}
                        />
                        <span>
                          {bk.label} ({bk.percent}%)
                        </span>
                      </span>
                    ))}
                </div>
              </div>

              {/* Top 5 Favorite Tracks */}
              <div className="space-y-2.5">
                <h3 className="text-[13px] font-bold uppercase tracking-wider text-white/60">
                  Top 5 bài hát nghe nhiều nhất
                </h3>
                <div className="rounded-2xl bg-white/[0.04] border border-white/[0.08] divide-y divide-white/[0.06] overflow-hidden">
                  {stats.topTracks.map((tr, idx) => (
                    <div
                      key={tr.songId}
                      className="px-4 py-3 flex items-center gap-3.5"
                    >
                      <span
                        className={`w-6 text-sm font-mono font-bold tabular-nums ${
                          idx === 0 ? "text-rose-300" : "text-white/45"
                        }`}
                      >
                        0{idx + 1}
                      </span>
                      <TrackThumbnail
                        src={tr.thumbnailUrl}
                        videoId={tr.songId}
                        alt={tr.title}
                        iconSize="sm"
                        className="w-10 h-10 rounded-xl shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-[13.5px] font-semibold text-white truncate">
                          {tr.title}
                        </div>
                        <div className="text-[11.5px] text-white/55 truncate">
                          {tr.artists?.map((a) => a.name).join(", ") || "Nghệ sĩ chưa rõ"}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[12.5px] font-semibold text-white tabular-nums">
                          {tr.playCount} lượt
                        </div>
                        <div className="text-[11px] text-white/50 tabular-nums">
                          {Math.max(1, Math.round(tr.listenSecs / 60))} phút
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {exportFeedback && (
            <div className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/35 text-[12px] text-emerald-200 flex items-center gap-2">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{exportFeedback}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="relative z-10 px-6 py-4 border-t border-white/[0.08] flex items-center justify-between gap-3 bg-[#111218]/85">
          <span className="text-[11.5px] text-white/45">
            Ảnh xuất chuẩn 1080×1350 PNG sắc nét
          </span>

          <button
            type="button"
            onClick={handleExportPng}
            disabled={!stats || stats.totalPlays === 0 || isExporting}
            className="min-h-[42px] px-5 rounded-full bg-white hover:bg-white/90 text-[#121216] text-[12.5px] font-bold flex items-center gap-2 transition-colors disabled:opacity-45 cursor-pointer shadow-lg"
          >
            {isExporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang tạo ảnh...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>Lưu ảnh khoe (PNG)</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
