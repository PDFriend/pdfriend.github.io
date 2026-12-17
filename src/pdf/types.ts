export type Rect = [number, number, number, number];
export type Point = [number, number];
export type RGB = [number, number, number];

export type FontChoice = "original" | "sans" | "serif" | "mono";

export interface TextStyle {
  font: FontChoice;
  size: number;
  color: RGB;
  bold: boolean;
  italic: boolean;
}

export interface PageInfo {
  width: number;
  height: number;
  rev: string; // changes whenever the page needs redrawing
}

export interface DocInfo {
  name: string;
  pages: PageInfo[];
  outline: OutlineNode[];
  canUndo: boolean;
  canRedo: boolean;
  encrypted: boolean;
  version: number;
}

export interface OutlineNode {
  title: string;
  page: number;
  children: OutlineNode[];
}

export interface TextLine {
  id: number;
  bbox: Rect;
  text: string;
  size: number;
  fontName: string;
  color: RGB;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

export interface AnnotInfo {
  index: number;
  type: string;
  rect: Rect;
  contents: string;
  note?: NoteStyle; // set for sticky notes made here (they can be edited and moved)
}

export type NoteKind = "sticky" | "box";
export interface NoteStyle {
  kind: NoteKind;
  color: RGB;
  size: number;
}

export interface WidgetInfo {
  index: number;
  kind: "text" | "checkbox" | "radio" | "combo" | "list" | "button" | "signature" | "other";
  name: string;
  value: string;
  rect: Rect;
  options: string[];
  readOnly: boolean;
  multiline: boolean;
}

export interface SearchHit {
  page: number;
  rects: Rect[];
}

export type AnnotRequest =
  | { kind: "highlight" | "underline" | "strikeout" | "squiggly"; p: Point; q: Point; color: RGB }
  | { kind: "rect" | "ellipse"; rect: Rect; color: RGB; width: number; fill: RGB | null }
  | { kind: "line" | "arrow"; a: Point; b: Point; color: RGB; width: number }
  | { kind: "ink"; strokes: Point[][]; color: RGB; width: number }
  | { kind: "note"; point: Point; text: string; color: RGB }
  | { kind: "stamp"; rect: Rect; image: Uint8Array };

export interface SaveOptions {
  flatten?: boolean;
  compress?: "none" | "light" | "strong";
  userPassword?: string;
  ownerPassword?: string;
  removePassword?: boolean;
}

export interface OutFile {
  name: string;
  data: Uint8Array;
}

export interface DocxRun {
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  color: string;
  font: string;
}
export type DocxBlock =
  | { type: "p"; runs: DocxRun[]; indent: number }
  | { type: "img"; png: Uint8Array; width: number; height: number };
export interface DocxPage {
  width: number;
  height: number;
  blocks: DocxBlock[];
}

export interface OcrWord {
  text: string;
  bbox: Rect; // in PDF page (fz) points
}
