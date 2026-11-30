// src/renderer/utils/lyricsTypography.ts

export type LyricsFontFamily = "sans" | "serif" | "rounded" | "mono";

export interface LyricsFontOption {
  id: LyricsFontFamily;
  label: string;
  hint: string;
  cssFamily: string;
}

export const LYRICS_FONT_OPTIONS: LyricsFontOption[] = [
  {
    id: "sans",
    label: "Sans hiện đại",
    hint: "Sạch sẽ, dễ đọc",
    cssFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  },
  {
    id: "serif",
    label: "Serif cổ điển",
    hint: "Thanh lịch, giàu cảm xúc",
    cssFamily: "'Lora', Georgia, 'Times New Roman', serif",
  },
  {
    id: "rounded",
    label: "Rounded mềm mại",
    hint: "Thân thiện, nhẹ nhàng",
    cssFamily: "'Nunito', 'Segoe UI', 'Inter', sans-serif",
  },
  {
    id: "mono",
    label: "Mono kỹ thuật",
    hint: "Gọn gàng, đồng đều",
    cssFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
  },
];

export function normalizeLyricsFontFamily(raw: unknown): LyricsFontFamily {
  if (raw === "sans" || raw === "serif" || raw === "rounded" || raw === "mono") {
    return raw;
  }
  return "sans";
}

export function getLyricsFontFamilyCss(family: LyricsFontFamily): string {
  const found = LYRICS_FONT_OPTIONS.find((opt) => opt.id === family);
  return found ? found.cssFamily : LYRICS_FONT_OPTIONS[0].cssFamily;
}
