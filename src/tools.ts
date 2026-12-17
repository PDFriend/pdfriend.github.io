import type { FontChoice, NoteKind, RGB } from "./pdf/types";

export type Tool =
  | "select" | "editText" | "addText" | "highlight" | "underline" | "strikeout" | "ink" | "rect" | "ellipse"
  | "line" | "arrow" | "note" | "image" | "signature" | "whiteout" | "redact" | "forms" | "space" | "arrange";

export interface ToolOptions {
  color: string;
  highlight: string;
  width: number;
  fill: boolean;
  font: Exclude<FontChoice, "original">;
  size: number;
  bold: boolean;
  italic: boolean;
  space: number; // points of answer space to insert
  keepFooters: boolean; // page numbers stay fixed when content moves
  noteKind: NoteKind;
  noteColor: RGB;
  noteSize: number;
}

export const defaultOptions: ToolOptions = {
  color: "#a0522d",
  highlight: "#ffd666",
  width: 2,
  fill: false,
  font: "sans",
  size: 12,
  bold: false,
  italic: false,
  space: 144,
  keepFooters: true,
  noteKind: "sticky",
  noteColor: [1, 0.89, 0.48],
  noteSize: 11,
};

export const DRAG_TOOLS: Tool[] = [
  "highlight", "underline", "strikeout", "rect", "ellipse", "line", "arrow", "whiteout", "redact", "image", "signature", "note",
];

export function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(c: RGB): string {
  return "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
}

export function cssFont(font: FontChoice, serif = false, mono = false) {
  const f = font === "original" ? (mono ? "mono" : serif ? "serif" : "sans") : font;
  return f === "serif" ? '"Times New Roman", Times, serif' : f === "mono" ? '"Courier New", Courier, monospace' : "Helvetica, Arial, sans-serif";
}
