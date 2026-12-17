/// <reference lib="webworker" />
// All PDF work happens here, inside a Web Worker, using MuPDF compiled to WebAssembly.
import * as mupdf from "mupdf";
import type * as MuPDF from "mupdf";
import type {
  NoteStyle,
  AnnotInfo, AnnotRequest, DocInfo, DocxBlock, DocxPage, DocxRun, OcrWord, OutFile, OutlineNode,
  Point, Rect, RGB, SaveOptions, SearchHit, TextLine, TextStyle, WidgetInfo,
} from "./types";


type Matrix = MuPDF.Matrix;
type PDFDocument = MuPDF.PDFDocument;
type PDFPage = MuPDF.PDFPage;
type Font = MuPDF.Font;
type PDFObject = MuPDF.PDFObject;

interface CachedLine extends TextLine {
  origin: Point;
  dir: Point;
  font: Font;
}

let doc: PDFDocument | null = null;
let docName = "document.pdf";
let encrypted = false;
let openPassword = "";
let version = 0;
// Per-page change tracking, so the editor only redraws pages that actually changed.
let epoch = 0;
const pageBumps = new Map<number, number>();
const lineCache = new Map<number, CachedLine[]>();
const fontRefCache = new Map<string, PDFObject>();

function requireDoc(): PDFDocument {
  if (!doc) throw new Error("No document is open");
  return doc;
}

function changed(page?: number) {
  version++;
  if (page === undefined) lineCache.clear();
  else lineCache.delete(page);
}

// Undo history is kept as whole-document snapshots. MuPDF's own journal does not cover its
// internal font/image resource cache, so re-adding a font after an undo would point at a
// deleted object. Reloading from a snapshot gives a clean document every time.
const undoStack: Uint8Array[] = [];
const redoStack: Uint8Array[] = [];
const HISTORY_BYTES = 400 * 1024 * 1024;

function snapshot(): Uint8Array {
  return requireDoc().saveToBuffer("").asUint8Array().slice();
}

function load(bytes: Uint8Array) {
  doc = new mupdf.PDFDocument(bytes);
  fontRefCache.clear();
  epoch++;
  pageBumps.clear();
  changed();
}

function trimHistory() {
  let total = undoStack.reduce((s, b) => s + b.length, 0) + redoStack.reduce((s, b) => s + b.length, 0);
  while (undoStack.length > 1 && (undoStack.length > 50 || total > HISTORY_BYTES)) total -= undoStack.shift()!.length;
}

/** Run a change as one undoable step. */
function op<T>(_name: string, page: number | undefined, fn: (d: PDFDocument) => T): T {
  const d = requireDoc();
  const before = snapshot();
  try {
    const r = fn(d);
    undoStack.push(before);
    redoStack.length = 0;
    trimHistory();
    if (page !== undefined) {
      const key = d.findPage(page).asIndirect();
      pageBumps.set(key, (pageBumps.get(key) ?? 0) + 1);
    }
    changed(page);
    return r;
  } catch (e) {
    load(before); // roll back a half-applied change
    throw e;
  }
}

function loadPage(i: number): PDFPage {
  return requireDoc().loadPage(i);
}

function apply(m: Matrix, p: Point): Point {
  return [p[0] * m[0] + p[1] * m[2] + m[4], p[0] * m[1] + p[1] * m[3] + m[5]];
}
function applyVec(m: Matrix, p: Point): Point {
  return [p[0] * m[0] + p[1] * m[2], p[0] * m[1] + p[1] * m[3]];
}
function fzToPdf(page: PDFPage): Matrix {
  return mupdf.Matrix.invert(page.getTransform());
}
function num(n: number) {
  return Number.isFinite(n) ? +n.toFixed(4) : 0;
}
function normRect(r: Rect): Rect {
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

// ---------------------------------------------------------------- conversion to PDF

const MIME: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", webp: "image/webp", jxr: "image/jxr",
  pnm: "image/x-portable-anymap", epub: "application/epub+zip", xps: "application/oxps", oxps: "application/oxps",
  cbz: "application/x-cbz", fb2: "text/xml", html: "text/html", htm: "text/html", xhtml: "application/xhtml+xml",
  txt: "text/plain", svg: "image/svg+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function magicFor(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? name;
}

function anyToPdf(bytes: Uint8Array, name: string): Uint8Array {
  const magic = magicFor(name);
  if (magic === "application/pdf") return bytes;
  const src = mupdf.Document.openDocument(bytes, magic);
  if (src.isPDF()) return bytes;
  try {
    src.layout(595, 842, 11); // A4 for reflowable documents (text, HTML, EPUB, Office)
  } catch {
    /* fixed-layout formats ignore this */
  }
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, "pdf", "compress");
  const n = src.countPages();
  for (let i = 0; i < n; i++) {
    const page = src.loadPage(i);
    const dev = writer.beginPage(page.getBounds());
    page.run(dev, mupdf.Matrix.identity);
    writer.endPage();
  }
  writer.close();
  return buf.asUint8Array().slice();
}

// ---------------------------------------------------------------- document

function outline(): OutlineNode[] {
  const d = requireDoc();
  const walk = (items: ReturnType<PDFDocument["loadOutline"]>): OutlineNode[] =>
    (items ?? []).map((it) => ({
      title: it.title ?? "",
      page: it.page ?? (it.uri ? safeResolve(it.uri) : -1),
      children: walk(it.down ?? []),
    }));
  try {
    return walk(d.loadOutline());
  } catch {
    return [];
  }
}
function safeResolve(uri: string) {
  try {
    return requireDoc().resolveLink(uri);
  } catch {
    return -1;
  }
}

/** A stamp that changes whenever what page i shows changes (content, annotations, rotation). */
function pageRev(d: PDFDocument, i: number) {
  const pobj = d.findPage(i);
  const key = pobj.asIndirect();
  const r = pobj.resolve();
  return [epoch, key, pageBumps.get(key) ?? 0, r.get("Contents").toString(), r.get("Annots").toString().length,
    r.getInheritable("Rotate").toString(), r.getInheritable("MediaBox").toString()].join("|");
}

function info(): DocInfo {
  const d = requireDoc();
  const n = d.countPages();
  const pages = [];
  for (let i = 0; i < n; i++) {
    const b = d.loadPage(i).getBounds();
    pages.push({ width: b[2] - b[0], height: b[3] - b[1], rev: pageRev(d, i) });
  }
  return {
    name: docName, pages, outline: outline(), canUndo: undoStack.length > 0, canRedo: redoStack.length > 0,
    encrypted, version,
  };
}

function open(bytes: Uint8Array, name: string, password?: string): DocInfo | { needsPassword: true } {
  const pdfBytes = anyToPdf(bytes, name);
  const d = new mupdf.PDFDocument(pdfBytes);
  if (d.needsPassword()) {
    if (!password || !d.authenticatePassword(password)) return { needsPassword: true };
    encrypted = true;
    openPassword = password;
  } else {
    encrypted = false;
    openPassword = "";
  }
  docName = name.replace(/\.[^.]+$/, "") + ".pdf";
  undoStack.length = 0;
  redoStack.length = 0;
  // Work on a decrypted copy; the original password is re-applied when saving.
  load(encrypted ? d.saveToBuffer("encrypt=none").asUint8Array().slice() : pdfBytes);
  return info();
}

function newBlank(): DocInfo {
  const d = new mupdf.PDFDocument();
  d.insertPage(-1, d.addPage([0, 0, 595, 842], 0, {}, ""));
  docName = "untitled.pdf";
  encrypted = false;
  undoStack.length = 0;
  redoStack.length = 0;
  load(d.saveToBuffer("").asUint8Array().slice());
  return info();
}

// ---------------------------------------------------------------- rendering

function render(index: number, scale: number) {
  const page = loadPage(index);
  const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  const w = pix.getWidth(), h = pix.getHeight(), stride = pix.getStride(), n = pix.getNumberOfComponents();
  const src = pix.getPixels();
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    let s = y * stride, o = y * w * 4;
    for (let x = 0; x < w; x++, s += n, o += 4) {
      out[o] = src[s]; out[o + 1] = src[s + 1]; out[o + 2] = src[s + 2]; out[o + 3] = 255;
    }
  }
  pix.destroy?.();
  return { width: w, height: h, pixels: out };
}

// ---------------------------------------------------------------- text lines

function fontTraits(font: Font) {
  const name = font.getName().replace(/^[A-Z]{6}\+/, "");
  const bold = font.isBold() || /bold|black|heavy|semibold|demi/i.test(name);
  const italic = font.isItalic() || /italic|oblique/i.test(name);
  const mono = font.isMono() || /courier|mono|consol|menlo/i.test(name);
  const serif = !mono && !/sans|arial|helvetica|verdana|calibri|segoe|roboto/i.test(name) &&
    (font.isSerif() || /times|serif|georgia|garamond|roman|minion|cambria|palatino|baskerville|book/i.test(name));
  return { name, bold, italic, mono, serif };
}

function toRGB(c: number[]): RGB {
  if (c.length === 1) return [c[0], c[0], c[0]];
  if (c.length === 4) {
    const k = c[3];
    return [(1 - c[0]) * (1 - k), (1 - c[1]) * (1 - k), (1 - c[2]) * (1 - k)];
  }
  if (c.length >= 3) return [c[0], c[1], c[2]];
  return [0, 0, 0];
}

function textLines(index: number): CachedLine[] {
  const cached = lineCache.get(index);
  if (cached) return cached;
  const page = loadPage(index);
  const lines: CachedLine[] = [];
  let cur: { bbox: Rect; dir: Point; chars: { c: string; origin: Point; font: Font; size: number; color: number[] }[] } | null = null;
  page.toStructuredText("preserve-whitespace").walk({
    beginLine(bbox, _wmode, dir) {
      cur = { bbox: bbox as Rect, dir: dir as Point, chars: [] };
    },
    onChar(c, origin, font, size, _quad, color) {
      cur?.chars.push({ c, origin: origin as Point, font, size, color: color as number[] });
    },
    endLine() {
      if (!cur || cur.chars.length === 0) return;
      const text = cur.chars.map((ch) => ch.c).join("");
      if (!text.trim()) return;
      // Use the most common font in the line as its style.
      const first = cur.chars.find((ch) => ch.c.trim()) ?? cur.chars[0];
      const t = fontTraits(first.font);
      lines.push({
        id: lines.length, bbox: cur.bbox, text: text.replace(/\s+$/, ""), size: first.size,
        fontName: t.name, color: toRGB(first.color), bold: t.bold, italic: t.italic, serif: t.serif,
        mono: t.mono, origin: cur.chars[0].origin, dir: cur.dir, font: first.font,
      });
    },
  });
  lineCache.set(index, lines);
  return lines;
}

function getTextLines(index: number): TextLine[] {
  return textLines(index).map(({ origin: _o, dir: _d, font: _f, ...rest }) => rest);
}

// ---------------------------------------------------------------- content-stream helpers

function ownResources(d: PDFDocument, page: PDFPage): PDFObject {
  const pobj = page.getObject();
  const own = pobj.get("Resources");
  if (own.isDictionary()) return own;
  const inherited = pobj.getInheritable("Resources");
  const dict = d.newDictionary();
  if (inherited.isDictionary()) inherited.forEach((v, k) => dict.put(k, v));
  pobj.put("Resources", dict);
  return pobj.get("Resources");
}

function addResource(d: PDFDocument, page: PDFPage, category: string, prefix: string, ref: PDFObject): string {
  const res = ownResources(d, page);
  let dict = res.get(category);
  if (!dict.isDictionary()) {
    res.put(category, d.newDictionary());
    dict = res.get(category);
  }
  let i = 1;
  while (!dict.get(prefix + i).isNull()) i++;
  dict.put(prefix + i, ref);
  return prefix + i;
}

function appendContent(d: PDFDocument, page: PDFPage, ops: string) {
  const pobj = page.getObject();
  const contents = pobj.get("Contents");
  const arr = d.newArray();
  arr.push(d.addStream("q\n", {}));
  if (contents.isArray()) contents.forEach((v) => arr.push(v));
  else if (!contents.isNull()) arr.push(contents);
  arr.push(d.addStream("\nQ\n", {}));
  arr.push(d.addStream(ops, {}));
  pobj.put("Contents", arr);
}

const BASE14: Record<string, [string, string, string, string]> = {
  sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
};
function base14(family: "sans" | "serif" | "mono", bold: boolean, italic: boolean): Font {
  return new mupdf.Font(BASE14[family][(bold ? 1 : 0) + (italic ? 2 : 0)]);
}

function canEncode(font: Font, text: string) {
  for (const ch of text) {
    if (ch === "\n" || ch === "\r") continue;
    if (font.encodeCharacter(ch) <= 0 && ch !== " ") return false;
  }
  return true;
}

function fontRef(d: PDFDocument, font: Font): PDFObject {
  const key = font.getName();
  let ref = fontRefCache.get(key);
  if (!ref) {
    ref = d.addFont(font);
    fontRefCache.set(key, ref);
  }
  return ref;
}

/** Write real, selectable text into the page content (not an annotation). Positions are in page (fz) space. */
function writeText(
  d: PDFDocument, page: PDFPage, origin: Point, dir: Point, text: string, font: Font, size: number,
  color: RGB, extra = "",
) {
  const inv = fzToPdf(page);
  const o = apply(inv, origin);
  let v = applyVec(inv, dir);
  const len = Math.hypot(v[0], v[1]) || 1;
  v = [v[0] / len, v[1] / len];
  const up: Point = [-v[1], v[0]];
  const name = addResource(d, page, "Font", "FEd", fontRef(d, font));
  let ops = `BT ${extra} /${name} ${num(size)} Tf ${color.map(num).join(" ")} rg\n`;
  text.split(/\r?\n/).forEach((line, i) => {
    const bx = o[0] - up[0] * i * size * 1.2, by = o[1] - up[1] * i * size * 1.2;
    const hex = [...line].map((ch) => Math.max(0, font.encodeCharacter(ch)).toString(16).padStart(4, "0")).join("");
    ops += `${num(v[0])} ${num(v[1])} ${num(up[0])} ${num(up[1])} ${num(bx)} ${num(by)} Tm <${hex}> Tj\n`;
  });
  ops += "ET\n";
  appendContent(d, page, ops);
}

function chooseFont(style: TextStyle, original?: CachedLine): Font {
  if (style.font === "original" && original) return original.font;
  const fam = style.font === "original" ? (original?.mono ? "mono" : original?.serif ? "serif" : "sans") : style.font;
  return base14(fam, style.bold, style.italic);
}

function removeText(page: PDFPage, rect: Rect, shrink = 0.2) {
  const [x0, y0, x1, y1] = normRect(rect);
  const h = y1 - y0;
  const r = page.createAnnotation("Redact");
  r.setRect([x0, y0 + h * shrink, x1, y1 - h * shrink]);
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
}

/** True text editing: removes the original glyphs, then writes the replacement in the same place. */
function editLine(index: number, lineId: number, newText: string, style: TextStyle) {
  const line = textLines(index).find((l) => l.id === lineId);
  if (!line) throw new Error("That line changed; click it again.");
  return op("Edit text", index, (d) => {
    const page = d.loadPage(index);
    removeText(page, line.bbox);
    if (!newText.trim()) return { fontUsed: "(deleted)" };
    let font = chooseFont(style, line);
    // An embedded font is often a subset that lacks new letters; fall back to a matching standard font.
    if (style.font === "original" && (!canEncode(font, newText) || !tryFontRef(d, font))) {
      font = base14(line.mono ? "mono" : line.serif ? "serif" : "sans", style.bold, style.italic);
    }
    writeText(d, page, line.origin, line.dir, newText, font, style.size, style.color);
    return { fontUsed: font.getName() };
  });
}

function tryFontRef(d: PDFDocument, font: Font) {
  try {
    fontRef(d, font);
    return true;
  } catch {
    return false;
  }
}

function addText(index: number, at: Point, text: string, style: TextStyle) {
  return op("Add text", index, (d) => {
    const page = d.loadPage(index);
    const font = chooseFont(style);
    writeText(d, page, [at[0], at[1] + style.size * 0.8], [1, 0], text, font, style.size, style.color);
  });
}

function whiteout(index: number, rect: Rect, color: RGB = [1, 1, 1]) {
  return op("Whiteout", index, (d) => {
    const page = d.loadPage(index);
    const inv = fzToPdf(page);
    const r = mupdf.Rect.transform(normRect(rect), inv);
    appendContent(d, page, `${color.map(num).join(" ")} rg ${num(r[0])} ${num(r[1])} ${num(r[2] - r[0])} ${num(r[3] - r[1])} re f\n`);
  });
}

function redact(index: number, rect: Rect) {
  return op("Redact", index, (d) => {
    const page = d.loadPage(index);
    const a = page.createAnnotation("Redact");
    a.setRect(normRect(rect));
    page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
  });
}

/**
 * Decode an image file for embedding. MuPDF drops the alpha channel of PNGs when embedding,
 * so transparent images (signatures, logos) are split into colour + a separate soft mask.
 */
function pdfImage(bytes: Uint8Array): MuPDF.Image {
  const img = new mupdf.Image(bytes);
  const pix = img.toPixmap();
  if (!pix.getAlpha()) return img;
  const w = pix.getWidth(), h = pix.getHeight(), n = pix.getNumberOfComponents(), stride = pix.getStride();
  const src = pix.getPixels();
  const gray = n === 2;
  const color = new mupdf.Pixmap(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  const mask = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, w, h], false);
  const cs = color.getStride(), ms = mask.getStride();
  const cp = color.getPixels(), mp = mask.getPixels();
  const cn = gray ? 1 : 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = y * stride + x * n;
      const a = src[s + n - 1];
      mp[y * ms + x] = a;
      for (let c = 0; c < cn; c++) {
        // MuPDF pixmaps are premultiplied; undo that so edges keep their real colour.
        cp[y * cs + x * cn + c] = a ? Math.min(255, Math.round((src[s + c] * 255) / a)) : 255;
      }
    }
  }
  return new mupdf.Image(color, new mupdf.Image(mask));
}

function insertImage(index: number, rect: Rect, bytes: Uint8Array) {
  return op("Insert image", index, (d) => {
    const page = d.loadPage(index);
    const ref = d.addImage(pdfImage(bytes));
    const name = addResource(d, page, "XObject", "ImEd", ref);
    const inv = fzToPdf(page);
    const r = mupdf.Rect.transform(normRect(rect), inv);
    appendContent(d, page, `q ${num(r[2] - r[0])} 0 0 ${num(r[3] - r[1])} ${num(r[0])} ${num(r[1])} cm /${name} Do Q\n`);
  });
}

// ---------------------------------------------------------------- annotations & forms

function addAnnot(index: number, req: AnnotRequest) {
  return op("Annotate", index, (d) => {
    const page = d.loadPage(index);
    switch (req.kind) {
      case "highlight": case "underline": case "strikeout": case "squiggly": {
        const quads = page.toStructuredText("").highlight(req.p, req.q);
        if (!quads.length) throw new Error("No text under that selection.");
        const type = { highlight: "Highlight", underline: "Underline", strikeout: "StrikeOut", squiggly: "Squiggly" }[req.kind] as MuPDF.PDFAnnotationType;
        const a = page.createAnnotation(type);
        a.setQuadPoints(quads);
        a.setColor(req.color);
        a.update();
        break;
      }
      case "rect": case "ellipse": {
        const a = page.createAnnotation(req.kind === "rect" ? "Square" : "Circle");
        a.setRect(normRect(req.rect));
        a.setColor(req.color);
        a.setBorderWidth(req.width);
        if (req.fill) a.setInteriorColor(req.fill);
        a.update();
        break;
      }
      case "line": case "arrow": {
        const a = page.createAnnotation("Line");
        a.setLine(req.a, req.b);
        a.setColor(req.color);
        a.setBorderWidth(req.width);
        if (req.kind === "arrow") a.setLineEndingStyles("None", "ClosedArrow");
        a.update();
        break;
      }
      case "ink": {
        const a = page.createAnnotation("Ink");
        a.setInkList(req.strokes);
        a.setColor(req.color);
        a.setBorderWidth(req.width);
        a.update();
        break;
      }
      case "note": {
        const a = page.createAnnotation("Text");
        a.setRect([req.point[0], req.point[1], req.point[0] + 20, req.point[1] + 20]);
        a.setContents(req.text);
        a.setColor(req.color);
        a.update();
        break;
      }
      case "stamp": {
        const a = page.createAnnotation("Stamp");
        a.setRect(normRect(req.rect));
        a.setStampImage(pdfImage(req.image));
        a.update();
        break;
      }
    }
  });
}

function listAnnots(index: number): AnnotInfo[] {
  return loadPage(index).getAnnotations()
    .map((a, i) => ({ index: i, type: a.getType(), rect: a.getBounds() as Rect, contents: safe(() => a.getContents(), ""), note: noteStyleOf(a) }))
    .filter((a) => a.type !== "Popup" && a.type !== "Link");
}

// ---------------------------------------------------------------- sticky notes

/** The style of a sticky note made here, or undefined for any other annotation. */
function noteStyleOf(a: MuPDF.PDFAnnotation): NoteStyle | undefined {
  const m = a.getObject().get("PDFriendNote");
  if (!m.isDictionary()) return undefined;
  const c = m.get("C");
  const color: RGB = c.isArray() ? [c.get(0).asNumber(), c.get(1).asNumber(), c.get(2).asNumber()] : [1, 0.9, 0.45];
  return { kind: m.get("K").asName() === "box" ? "box" : "sticky", color, size: m.get("S").isNumber() ? m.get("S").asNumber() : 11 };
}

/** Wrap text into lines that fit `width` points in the given font and size. */
function wrapText(font: Font, size: number, text: string, width: number): string[] {
  const w = (s: string) => [...s].reduce((n, ch) => n + font.advanceGlyph(font.encodeCharacter(ch)), 0) * size;
  const out: string[] = [];
  for (const para of text.replace(/\r/g, "").split("\n")) {
    let line = "";
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const tryLine = line + word;
      if (w(tryLine.trimEnd()) <= width || !line.trim()) {
        // A single word wider than the note is broken by characters.
        if (!line.trim() && w(word) > width) {
          let chunk = "";
          for (const ch of word) { if (w(chunk + ch) > width && chunk) { out.push(chunk); chunk = ""; } chunk += ch; }
          line = chunk;
        } else line = tryLine;
      } else {
        out.push(line.trimEnd());
        line = word.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/**
 * Draw a note's look into its annotation: a paper-coloured square with a folded corner and a
 * soft shadow ("sticky"), or an outlined text box ("box"). The text wraps to the note's width,
 * and the note grows to fit it. `at` is the top-left corner in page space.
 */
function drawNote(d: PDFDocument, a: MuPDF.PDFAnnotation, at: Point, width: number, text: string, style: NoteStyle) {
  const font = base14("sans", false, false);
  const pad = 9, size = style.size, lead = size * 1.3;
  const lines = wrapText(font, size, text, width - pad * 2);
  const h = Math.max(size * 2 + pad * 2, lines.length * lead + pad * 2 - (lead - size));
  const shadow = style.kind === "sticky" ? 3 : 0;
  const W = width + shadow, Hh = h + shadow;
  a.setRect([at[0], at[1], at[0] + W, at[1] + Hh]);
  a.setContents(text);
  a.setDefaultAppearance("Helv", size, [0.17, 0.13, 0.1]);
  a.setColor(style.color);
  a.update(); // let MuPDF write its own fields first; our drawing below replaces its appearance

  const fontObj = fontRef(d, font);
  const gs = d.addObject({ Type: "ExtGState", ca: 0.18 });
  const [r, g, bl] = style.color;
  const darker = style.color.map((v) => num(v * 0.82)).join(" ");
  let ops = "";
  // Form space: origin bottom-left, y up. The note body sits above the shadow offset.
  const top = Hh;
  if (style.kind === "sticky") {
    const fold = 14;
    ops += `q /GS0 gs 0 0 0 rg ${shadow} 0 ${num(width)} ${num(h)} re f Q\n`;
    ops += `${num(r)} ${num(g)} ${num(bl)} rg 0 ${num(top)} m ${num(width)} ${num(top)} l ${num(width)} ${num(shadow + fold)} l ${num(width - fold)} ${shadow} l 0 ${shadow} l h f\n`;
    ops += `${darker} rg ${num(width)} ${num(shadow + fold)} m ${num(width - fold)} ${num(shadow + fold)} l ${num(width - fold)} ${shadow} l h f\n`;
    ops += `${darker} RG 0.6 w 0.3 ${num(top - 0.3)} m ${num(width - 0.3)} ${num(top - 0.3)} l ${num(width - 0.3)} ${num(shadow + fold)} l ${num(width - fold)} ${num(shadow + 0.3)} l 0.3 ${num(shadow + 0.3)} l h S\n`;
  } else {
    const bc = style.color.every((v) => v > 0.6) ? style.color.map((v) => v * 0.62) : style.color;
    ops += `1 1 1 rg ${bc.map(num).join(" ")} RG 1.2 w 0.6 0.6 ${num(width - 1.2)} ${num(h - 1.2)} re B\n`;
  }
  ops += `BT /F0 ${num(size)} Tf 0.17 0.13 0.1 rg\n`;
  lines.forEach((ln, i) => {
    const hex = [...ln].map((ch) => Math.max(0, font.encodeCharacter(ch)).toString(16).padStart(4, "0")).join("");
    ops += `1 0 0 1 ${pad} ${num(top - pad - size * 0.85 - i * lead)} Tm <${hex}> Tj\n`;
  });
  ops += "ET\n";
  a.setAppearance(null, null, mupdf.Matrix.identity, [0, 0, W, Hh], { Font: { F0: fontObj }, ExtGState: { GS0: gs } }, ops);

  const meta = d.newDictionary();
  meta.put("K", d.newName(style.kind));
  meta.put("C", style.color);
  meta.put("S", size);
  a.getObject().put("PDFriendNote", meta);
}

function addNote(index: number, at: Point, width: number, text: string, style: NoteStyle) {
  return op("Sticky note", index, (d) => {
    const a = d.loadPage(index).createAnnotation("FreeText");
    drawNote(d, a, at, Math.max(60, width), text, style);
  });
}

/** Change a sticky note's text, look or position (`at` = new top-left; omit to keep it). */
function updateNote(index: number, annotIndex: number, text: string, style: NoteStyle, at?: Point, width?: number) {
  return op("Edit note", index, (d) => {
    const a = d.loadPage(index).getAnnotations()[annotIndex];
    if (!a || a.getType() !== "FreeText") throw new Error("That note no longer exists.");
    const r = a.getRect();
    const shadow = (noteStyleOf(a)?.kind ?? "sticky") === "sticky" ? 3 : 0;
    drawNote(d, a, at ?? [r[0], r[1]], width ?? r[2] - r[0] - shadow, text, style);
  });
}

function deleteAnnot(index: number, annotIndex: number) {
  return op("Delete annotation", index, (d) => {
    const page = d.loadPage(index);
    const a = page.getAnnotations()[annotIndex];
    if (a) page.deleteAnnotation(a);
  });
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function listWidgets(index: number): WidgetInfo[] {
  return loadPage(index).getWidgets().map((w, i) => {
    const kind: WidgetInfo["kind"] = w.isText() ? "text" : w.isCheckbox() ? "checkbox" : w.isRadioButton() ? "radio"
      : w.isComboBox() ? "combo" : w.isListBox() ? "list" : w.isPushButton() ? "button"
      : w.getFieldType() === "signature" ? "signature" : "other";
    return {
      index: i, kind, name: safe(() => w.getName(), ""), value: safe(() => w.getValue(), ""),
      rect: w.getBounds() as Rect, options: kind === "combo" || kind === "list" ? safe(() => w.getOptions(), []) : [],
      readOnly: w.isReadOnly(), multiline: kind === "text" && w.isMultiline(),
    };
  });
}

function setWidget(index: number, widgetIndex: number, value: string | boolean) {
  return op("Fill form", index, (d) => {
    const w = d.loadPage(index).getWidgets()[widgetIndex];
    if (!w) return;
    if (w.isText()) w.setTextValue(String(value));
    else if (w.isChoice()) w.setChoiceValue(String(value));
    else if (w.isCheckbox() || w.isRadioButton()) w.toggle();
    w.update();
  });
}

// ---------------------------------------------------------------- pages

function rotatePages(indices: number[], delta: number) {
  return op("Rotate", undefined, (d) => {
    for (const i of indices) {
      const pobj = d.findPage(i);
      const cur = pobj.getInheritable("Rotate");
      const r = ((cur.isNumber() ? cur.asNumber() : 0) + delta + 360) % 360;
      pobj.put("Rotate", r);
    }
  });
}

function deletePages(indices: number[]) {
  return op("Delete pages", undefined, (d) => {
    if (indices.length >= d.countPages()) throw new Error("A PDF needs at least one page.");
    [...indices].sort((a, b) => b - a).forEach((i) => d.deletePage(i));
  });
}

function reorder(order: number[]) {
  return op("Reorder pages", undefined, (d) => d.rearrangePages(order));
}

function insertBlank(at: number) {
  return op("Insert page", undefined, (d) => {
    const ref = d.countPages() > 0 ? d.loadPage(Math.max(0, Math.min(at - 1, d.countPages() - 1))).getBounds() : [0, 0, 595, 842];
    d.insertPage(at, d.addPage([0, 0, ref[2] - ref[0], ref[3] - ref[1]], 0, {}, ""));
  });
}

function duplicatePage(i: number) {
  return op("Duplicate page", undefined, (d) => {
    const copy = new mupdf.PDFDocument(d.saveToBuffer(""));
    const map = d.newGraftMap();
    map.graftPage(i + 1, copy, i);
    // Grafting copies the page content but not its annotations, so copy those across too.
    const srcAnnots = copy.findPage(i).get("Annots");
    if (srcAnnots.isArray()) {
      const dst = d.findPage(i + 1);
      const arr = d.newArray();
      srcAnnots.forEach((a) => {
        const subtype = a.resolve().get("Subtype");
        if (subtype.isName() && (subtype.asName() === "Popup" || subtype.asName() === "Widget")) return;
        const g = map.graftObject(a);
        g.resolve().put("P", dst);
        g.resolve().delete("Popup");
        arr.push(g);
      });
      dst.put("Annots", arr);
    }
  });
}

function mergeIn(bytes: Uint8Array, name: string, at: number) {
  return op("Insert document", undefined, (d) => {
    const src = new mupdf.PDFDocument(anyToPdf(bytes, name));
    if (src.needsPassword()) throw new Error(`${name} is password protected.`);
    const map = d.newGraftMap();
    const n = src.countPages();
    const pos = at < 0 ? d.countPages() : at;
    for (let i = 0; i < n; i++) map.graftPage(pos + i, src, i);
    return n;
  });
}

function extract(indices: number[]): Uint8Array {
  const d = requireDoc();
  const out = new mupdf.PDFDocument();
  const map = out.newGraftMap();
  indices.forEach((i, k) => map.graftPage(k, d, i));
  return out.saveToBuffer("garbage=deduplicate,compress").asUint8Array().slice();
}

// ---------------------------------------------------------------- answer space

/**
 * Bounding boxes (page space, y down) of everything drawn on a page: each text line,
 * image and vector shape. Full-page backgrounds and frames are left out.
 */
function pageElements(page: PDFPage): Rect[] {
  const b = page.getBounds();
  const W = b[2] - b[0], H = b[3] - b[1];
  const els: Rect[] = [];
  page.toStructuredText("preserve-images").walk({
    beginLine(bbox) { els.push(bbox as Rect); },
    onImageBlock(bbox) { els.push(bbox as Rect); },
  });
  // Lines, rules and shapes don't show up in text extraction, so collect them with a device.
  const stroke = new mupdf.StrokeState({ lineCap: "Butt", lineJoin: "Miter", lineWidth: 0, miterLimit: 10 });
  // Devices see drawing even where it's clipped away (e.g. pages rearranged into slices),
  // so track the clip and keep only the visible part of each shape.
  const clips: Rect[] = [];
  const clipTo = (r: Rect): Rect | null => {
    const c = clips[clips.length - 1];
    const out: Rect = c ? [Math.max(r[0], c[0]), Math.max(r[1], c[1]), Math.min(r[2], c[2]), Math.min(r[3], c[3])] : r;
    return out[2] >= out[0] && out[3] >= out[1] ? out : null;
  };
  const add = (r: Rect) => { const v = clipTo(r); if (v) els.push(v); };
  const pushClip = (r: Rect) => clips.push(clipTo(r) ?? [0, 0, -1, -1]);
  const dev = new mupdf.Device({
    fillPath(path, _eo, ctm) { add(path.getBounds(stroke, ctm) as Rect); },
    strokePath(path, st, ctm) { add(path.getBounds(st, ctm) as Rect); },
    fillImage(_img, ctm) { add(mupdf.Rect.transform([0, 0, 1, 1], ctm) as Rect); },
    fillImageMask(_img, ctm) { add(mupdf.Rect.transform([0, 0, 1, 1], ctm) as Rect); },
    clipPath(path, _eo, ctm) { pushClip(path.getBounds(stroke, ctm) as Rect); },
    clipStrokePath(path, st, ctm) { pushClip(path.getBounds(st, ctm) as Rect); },
    clipText(text, ctm) { pushClip(text.getBounds(stroke, ctm) as Rect); },
    clipStrokeText(text, st, ctm) { pushClip(text.getBounds(st, ctm) as Rect); },
    clipImageMask(_img, ctm) { pushClip(mupdf.Rect.transform([0, 0, 1, 1], ctm) as Rect); },
    popClip() { clips.pop(); },
  });
  try {
    page.runPageContents(dev, mupdf.Matrix.identity);
  } finally {
    dev.close();
  }
  return els.filter((r) => {
    const w = r[2] - r[0], h = r[3] - r[1];
    if (!(w >= 0 && h >= 0) || !Number.isFinite(r[1]) || !Number.isFinite(r[3])) return false;
    if (h > H * 0.75 || (w > W * 0.9 && h > H * 0.4)) return false; // backgrounds, page frames
    return r[3] > b[1] && r[1] < b[3];
  });
}

/** Merge element boxes into vertical bands of content, top to bottom. */
function contentBands(els: Rect[]): [number, number][] {
  const iv = els.map((r) => [r[1], r[3]] as [number, number]).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [t, bt] of iv) {
    const last = out[out.length - 1];
    if (last && t <= last[1] + 0.5) last[1] = Math.max(last[1], bt);
    else out.push([t, bt]);
  }
  return out;
}

/**
 * Places where space can be inserted cleanly: just below each band of content.
 * "major" marks gaps clearly bigger than normal line spacing (between paragraphs, questions,
 * list items), which is where answer space usually goes.
 */
function spaceCuts(index: number): { y: number; major: boolean }[] {
  const page = loadPage(index);
  const b = page.getBounds();
  const bands = contentBands(pageElements(page));
  const gaps = bands.map((band, i) => (bands[i + 1]?.[0] ?? b[3]) - band[1]);
  const inner = gaps.slice(0, -1).filter((g) => g >= 0).sort((x, y) => x - y);
  const lineGap = inner.length >= 3 ? Math.min(6, Math.max(1, inner[Math.floor(inner.length / 4)])) : 3; // typical spacing between lines
  const cuts: { y: number; major: boolean }[] = [];
  bands.forEach((band, i) => {
    const gap = gaps[i];
    if (gap < 1.5) return;
    cuts.push({ y: band[1] + Math.min(4, gap / 2), major: i === bands.length - 1 || gap > Math.max(lineGap * 1.7, lineGap + 3.5) });
  });
  return cuts;
}

// Whether page numbers / footers stay fixed when content moves (the user can turn this off).
let keepFooters = true;
function setKeepFooters(on: boolean) {
  keepFooters = on;
  lineCache.clear();
}

const PAGE_NUMBER = /^(page\s*)?[-–—]?\s*([0-9]{1,4}|[ivxlcdm]{1,7})\s*[-–—]?(\s*(of|\/)\s*[0-9]{1,4})?$/i;

/**
 * A footer must look like one: a page number ("2", "ii", "Page 2", "2 of 5", "– 2 –"), or a
 * line or two of short text centred on the page. A left-aligned line such as "(b) Find E(X)."
 * that happens to sit low on the page is not a footer.
 */
function looksLikeFooter(page: PDFPage, top: number) {
  const b = page.getBounds();
  const lines: { text: string; box: Rect }[] = [];
  let cur = "", box: Rect | null = null;
  page.toStructuredText("").walk({
    beginLine(bb) { cur = ""; box = bb as Rect; },
    onChar(c) { cur += c; },
    endLine() { if (box && box[1] >= top - 1 && cur.trim()) lines.push({ text: cur.trim(), box }); },
  });
  if (!lines.length || lines.length > 2) return false;
  if (lines.every((l) => PAGE_NUMBER.test(l.text))) return true;
  const W = b[2] - b[0], mid = (b[0] + b[2]) / 2;
  return lines.every((l) => l.text.length <= 40 && Math.abs((l.box[0] + l.box[2]) / 2 - mid) < W * 0.08);
}

/** Where content sits on a page: body elements, a fixed footer (page number) and usable limits. */
function pageFootprint(page: PDFPage) {
  const pobj = page.getObject();
  const rot = pobj.getInheritable("Rotate");
  if (rot.isNumber() && rot.asNumber() % 360 !== 0) throw new Error("Rotate this page back to upright first.");
  const b = page.getBounds();
  const H = b[3];
  const els = pageElements(page);
  // A page number or footer stays where it is. Look at the bottom-most separate block on the
  // page: if it sits in the bottom 15% and is a line or two of short text, it's the footer.
  const bands = contentBands(els);
  let footerTop: number | null = null;
  if (bands.length > 1) {
    let j = bands.length - 1;
    while (j > 0 && bands[j][0] - bands[j - 1][1] < 6) j--; // lines closer than 6pt belong together
    const fTop = bands[j][0];
    const inZone = fTop >= b[1] + (H - b[1]) * 0.85;
    if (keepFooters && j > 0 && inZone && bands[bands.length - 1][1] - fTop <= 30 && looksLikeFooter(page, fTop)) footerTop = fTop - 2;
  }
  const body = footerTop === null ? els : els.filter((e) => e[1] < footerTop!);
  const contentBottom = Math.max(b[1], ...body.map((e) => e[3]));
  const limit = Math.min((footerTop ?? H) - 6, Math.max(contentBottom, H - 54));
  const topMargin = Math.min(108, Math.max(36, Math.min(...body.map((e) => e[1]), 72) - b[1])) + b[1];
  return { b, H, body, footerTop, limit, topMargin };
}

/**
 * Rearranged pages are stored as a flat list of "pieces": a horizontal slice of some original
 * content (a form XObject), shifted vertically. Moving things again just edits this list, so
 * drawing cost stays proportional to the number of pieces instead of growing with every
 * operation (nesting pages inside pages made each move several times slower than the last).
 */
interface Piece {
  form: PDFObject; // form XObject holding the original content
  ctm: Matrix; // maps that content's PDF space to its page space (y down)
  y0: number; // slice of the original, in its page space
  y1: number;
  dy: number; // how far the slice is moved down
}

const FAR = 100000;

function contentRefs(pobj: PDFObject): PDFObject[] {
  const c = pobj.get("Contents");
  const out: PDFObject[] = [];
  if (c.isArray()) c.forEach((v) => out.push(v));
  else if (!c.isNull()) out.push(c);
  return out;
}

/** Bundle some content streams of a page into a form XObject. */
function makeForm(d: PDFDocument, pobj: PDFObject, streams: PDFObject[]): PDFObject | null {
  const parts: Uint8Array[] = [];
  // Streams must be read through their reference; resolving first drops the stream data.
  for (const o of streams) if (o.isStream()) parts.push(o.readStream().asUint8Array().slice());
  const enc = new TextEncoder();
  const dec = new TextDecoder("latin1");
  const blank = (p: Uint8Array) => p.length < 64 && /^[\sqQ]*$/.test(dec.decode(p));
  if (parts.every(blank)) return null; // nothing drawn (only our own q/Q wrappers)
  const chunks = [enc.encode("q\n"), ...parts.flatMap((p) => [p, enc.encode("\n")]), enc.encode("Q\n")];
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  chunks.reduce((o, c) => (bytes.set(c, o), o + c.length), 0);
  return d.addStream(bytes, {
    Type: "XObject", Subtype: "Form", BBox: pobj.getInheritable("MediaBox"), Resources: pobj.getInheritable("Resources"),
  });
}

/** What a page currently shows, as pieces. Content we didn't lay out becomes one full piece. */
function pagePieces(d: PDFDocument, page: PDFPage): Piece[] {
  const pobj = page.getObject();
  const refs = contentRefs(pobj);
  const meta = pobj.get("PDFriendPieces");
  const mine = pobj.get("PDFriendContent");
  let pieces: Piece[] = [];
  let others = refs;
  if (meta.isArray() && mine.isIndirect()) {
    const n = mine.asIndirect();
    const isMine = (r: PDFObject) => r.isIndirect() && r.asIndirect() === n;
    if (refs.some(isMine)) {
      meta.forEach((e) => {
        const v = (i: number) => e.get(i).asNumber();
        pieces.push({ form: e.get(0), ctm: [v(1), v(2), v(3), v(4), v(5), v(6)], y0: v(7), y1: v(8), dy: v(9) });
      });
      others = refs.filter((r) => !isMine(r));
    }
  }
  const extra = others.length ? makeForm(d, pobj, others) : null;
  if (extra) pieces = [...pieces, { form: extra, ctm: page.getTransform(), y0: -FAR, y1: FAR, dy: 0 }];
  return pieces;
}

/** The part of `pieces` showing between page heights a and b, moved down by dy. */
function slicePieces(pieces: Piece[], a: number, b: number, dy: number): Piece[] {
  const out: Piece[] = [];
  if (b <= a) return out;
  for (const p of pieces) {
    const lo = Math.max(a, p.y0 + p.dy), hi = Math.min(b, p.y1 + p.dy);
    if (hi > lo) out.push({ form: p.form, ctm: p.ctm, y0: lo - p.dy, y1: hi - p.dy, dy: p.dy + dy });
  }
  return out;
}

/** Replace a page's content with the given pieces (and remember them for next time). */
function writePieces(d: PDFDocument, page: PDFPage, pieces: Piece[]) {
  const pobj = page.getObject();
  const b = page.getBounds();
  const inv = fzToPdf(page);
  const names = new Map<number, string>();
  const xobj: Record<string, PDFObject> = {};
  const meta = d.newArray();
  let ops = "";
  for (const p of pieces) {
    const key = p.form.asIndirect();
    let name = names.get(key);
    if (!name) { name = `F${names.size}`; names.set(key, name); xobj[name] = p.form; }
    const lo = Math.max(p.y0 + p.dy, -FAR), hi = Math.min(p.y1 + p.dy, FAR);
    const r = mupdf.Rect.transform([b[0] - 2000, lo, b[2] + 2000, hi], inv);
    const m = mupdf.Matrix.concat(mupdf.Matrix.concat(p.ctm, mupdf.Matrix.translate(0, p.dy)), inv);
    ops += `q ${num(r[0])} ${num(r[1])} ${num(r[2] - r[0])} ${num(r[3] - r[1])} re W n ${m.map(num).join(" ")} cm /${name} Do Q\n`;
    const e = d.newArray();
    e.push(p.form);
    [...p.ctm, p.y0, p.y1, p.dy].forEach((v) => e.push(num(v)));
    meta.push(e);
  }
  const stream = d.addStream(ops, {});
  pobj.put("Contents", stream);
  pobj.put("Resources", d.addObject({ XObject: xobj }));
  pobj.put("PDFriendPieces", meta);
  pobj.put("PDFriendContent", stream);
}

/**
 * Insert `gap` points of blank space at height `cut` on a page. Content below the cut moves
 * down; whatever no longer fits moves to a new page inserted right after.
 */
function insertSpace(index: number, cut: number, gap: number) {
  return op("Add space", undefined, (d) => {
    const page = d.loadPage(index);
    const { H, body, footerTop, limit } = pageFootprint(page);

    // Never cut through a line: move the cut up above anything that straddles it.
    let y = cut;
    for (;;) {
      const straddler = body.find((e) => e[1] < y - 0.5 && e[3] > y + 0.5);
      if (!straddler) break;
      y = straddler[1] - 1;
    }

    // Decide what spills onto the next page, splitting only between lines.
    const below = body.filter((e) => e[1] >= y - 0.5);
    let split = Infinity;
    for (const e of below) if (e[3] + gap > limit) split = Math.min(split, e[1]);
    if (Number.isFinite(split)) {
      for (let changed = true; changed;) {
        changed = false;
        for (const e of below) if (e[1] < split - 0.5 && e[3] > split + 0.5) { split = e[1]; changed = true; }
      }
      split = Math.max(y, split - 1);
    }
    const spills = Number.isFinite(split);

    const src = pagePieces(d, page);
    const end = footerTop ?? H + FAR;
    writePieces(d, page, [
      ...slicePieces(src, -FAR, y, 0), // everything above the cut stays put
      ...slicePieces(src, y, spills ? split : end, gap), // the part below moves down
      ...(footerTop !== null ? slicePieces(src, footerTop, FAR, 0) : []), // footer stays at the bottom
    ]);
    if (spills) {
      const spilled = body.filter((e) => e[1] >= split - 0.5 && e[1] < end);
      const lines = contentBands(spilled);
      const spillBottom = Math.max(split + 1, ...spilled.map((e) => e[3]));
      flowOn(d, page, index, [{ top: lines[0]?.[0] ?? split, bottom: Math.min(spillBottom, end), to: split + gap, src, pad: [1, 3], lines }], 0);
    }
    return { newPage: spills };
  });
}

export interface Block { top: number; bottom: number; lines?: [number, number][] }
type Move = Block & { to: number };

function blocksOf(page: PDFPage) {
  const { body, footerTop, limit } = pageFootprint(page);
  const bands = contentBands(body);
  const gaps = bands.slice(0, -1).map((band, i) => bands[i + 1][0] - band[1]);
  const sorted = gaps.filter((g) => g >= 0).sort((x, y) => x - y);
  // Typical spacing between lines; pages with only a few gaps (or one huge one) fall back to normal text spacing.
  // Typical spacing between lines of a paragraph: one of the tighter gaps on the page (formulas
  // and lists add bigger gaps that shouldn't count), within normal text spacing.
  const lineGap = sorted.length >= 3 ? Math.min(6, Math.max(1, sorted[Math.floor(sorted.length / 4)])) : 3;
  const isBreak = (g: number) => g > Math.max(lineGap * 1.7, lineGap + 3.5);
  const blocks: Block[] = [];
  bands.forEach((band, i) => {
    if (i === 0 || isBreak(gaps[i - 1])) blocks.push({ top: band[0], bottom: band[1], lines: [[band[0], band[1]]] });
    else {
      const b = blocks[blocks.length - 1];
      b.bottom = Math.max(b.bottom, band[1]);
      b.lines!.push([band[0], band[1]]);
    }
  });
  return { blocks, limit, footerTop, lineGap };
}

/**
 * The blocks a page can be rearranged by: questions, paragraphs and list items
 * (runs of lines separated by more than normal line spacing). The footer is left out.
 */
function pageBlocks(index: number): { blocks: Block[]; limit: number; footerTop: number | null } {
  const { blocks, limit, footerTop } = blocksOf(loadPage(index));
  return { blocks, limit, footerTop };
}

/** Padding to draw around each block: a little breathing room, never into its neighbours. */
function blockPads(list: Block[]): Map<Block, [number, number]> {
  const byTop = [...list].sort((a, b) => a.top - b.top);
  const pads = new Map<Block, [number, number]>();
  byTop.forEach((m, i) => {
    const prev = byTop[i - 1], next = byTop[i + 1];
    pads.set(m, [Math.min(4, prev ? (m.top - prev.bottom) / 2 : 4), Math.min(4, next ? (next.top - m.bottom) / 2 : 4)]);
  });
  return pads;
}

interface Item extends Move { src: Piece[]; pad: [number, number]; lines?: [number, number][] }

function canArrange(page: PDFPage) {
  try { pageFootprint(page); return true; } catch { return false; }
}

/**
 * Split an item between two of its lines so the first part ends above `limit`.
 * Returns null when not even its first line fits, or when it fits whole.
 */
function splitItem(m: Item, limit: number): [Item, Item] | null {
  const lines = m.lines?.length ? m.lines : [[m.top, m.bottom] as [number, number]];
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (m.to + (lines[i][1] - m.top) <= limit + 0.5) last = i;
    else break;
  }
  if (last < 0 || last === lines.length - 1) return null;
  const half = Math.max(0, (lines[last + 1][0] - lines[last][1]) / 2);
  const first: Item = { ...m, bottom: lines[last][1], lines: lines.slice(0, last + 1), pad: [m.pad[0], Math.min(m.pad[1], half)] };
  const rest: Item = {
    ...m, top: lines[last + 1][0], lines: lines.slice(last + 1), to: m.to + (lines[last + 1][0] - m.top),
    pad: [Math.min(m.pad[1], half), m.pad[1]],
  };
  return [first, rest];
}

/**
 * Lay items out on a page at their `to` positions (footer kept). Whatever runs past the
 * bottom is split between lines where possible, and the rest flows onto the top of the next
 * page, pushing that page's content down (like a word processor); only when there is no next
 * page is a new one added.
 */
function layOut(d: PDFDocument, page: PDFPage, index: number, items: Item[], footerSrc: Piece[] | null, depth = 0): number {
  const { footerTop, limit, topMargin } = pageFootprint(page);
  const draw = (m: Item, to: number) => slicePieces(m.src, m.top - m.pad[0], m.bottom + m.pad[1], to - m.top);
  const placed = [...items].sort((a, b) => a.to - b.to);
  const here: Piece[] = [];
  let rest: Item[] = [];
  let placedAny = false;
  for (let k = 0; k < placed.length; k++) {
    const m = placed[k];
    if (m.to + (m.bottom - m.top) <= limit + 0.5) { here.push(...draw(m, Math.max(0, m.to))); placedAny = true; continue; }
    const parts = splitItem(m, limit);
    if (parts) {
      here.push(...draw(parts[0], parts[0].to));
      rest = [parts[1], ...placed.slice(k + 1)];
    } else if (!placedAny && m.to <= topMargin + 1) {
      // A single line taller than the page: place it anyway rather than spill forever.
      here.push(...draw(m, m.to));
      rest = placed.slice(k + 1);
    } else {
      rest = placed.slice(k);
    }
    break;
  }
  if (footerTop !== null && footerSrc) here.push(...slicePieces(footerSrc, footerTop, FAR, 0));
  writePieces(d, page, here);
  return flowOn(d, page, index, rest, depth);
}

/** The first line of text at or below `y` on a page. */
function firstTextBelow(page: PDFPage, y: number) {
  let best: { top: number; text: string } | null = null;
  let cur = "", top = 0;
  page.toStructuredText("").walk({
    beginLine(b) { cur = ""; top = b[1]; },
    onChar(c) { cur += c; },
    endLine() { if (top >= y - 1 && cur.trim() && (!best || top < best.top)) best = { top, text: cur.trim() }; },
  });
  return (best as { top: number; text: string } | null)?.text ?? "";
}

/**
 * Continue overflowing items at the top of the following page (or new pages at the end).
 * The incoming content always comes first; the next page's own content moves down behind it
 * as one piece, so reading order is kept.
 */
function flowOn(d: PDFDocument, page: PDFPage, index: number, over: Item[], depth: number): number {
  if (!over.length) return 0;
  const nextIndex = index + 1;
  const next = nextIndex < d.countPages() && depth < 500 ? d.loadPage(nextIndex) : null;
  const nextFoot = next && canArrange(next) ? pageFootprint(next) : null;
  const { topMargin } = nextFoot ?? pageFootprint(page);

  // Keep the gaps between the overflowing items, starting at the next page's top margin.
  const incoming: Item[] = [];
  let y = topMargin, prevEnd: number | null = null;
  for (const m of over) {
    const h = m.bottom - m.top;
    const top = prevEnd === null ? topMargin : y + Math.max(4, m.to - prevEnd);
    incoming.push({ ...m, to: top });
    y = top + h;
    prevEnd = m.to + h;
  }

  if (next && nextFoot) {
    const nSrc = pagePieces(d, next);
    const info = blocksOf(next);
    const pads = blockPads(info.blocks);
    const own: Item[] = info.blocks.map((b) => ({ ...b, to: b.top, src: nSrc, pad: pads.get(b)! }));
    if (own.length) {
      const firstTop = Math.min(...own.map((o) => o.top));
      // If the next page starts mid-sentence (it continues what we just moved), use normal line
      // spacing; otherwise a paragraph gap.
      const continues = /^[a-z(,.;:)\]]/.test(firstTextBelow(next, firstTop));
      const gap = continues ? Math.max(2, info.lineGap) : Math.max(10, info.lineGap * 3);
      const shift = Math.max(0, y + gap - firstTop);
      for (const o of own) o.to = o.top + shift;
    }
    return layOut(d, next, nextIndex, [...incoming, ...own], nSrc, depth + 1);
  }

  // No following page to flow into: add one after this page.
  const mediabox = page.getObject().getInheritable("MediaBox");
  const mb = [0, 1, 2, 3].map((i) => mediabox.get(i).asNumber()) as Rect;
  const np = d.addPage(mb, 0, {}, "");
  const crop = page.getObject().getInheritable("CropBox");
  if (!crop.isNull()) np.put("CropBox", crop);
  d.insertPage(nextIndex, np);
  return 1 + layOut(d, d.loadPage(nextIndex), nextIndex, incoming, null, depth + 1);
}

/**
 * Redraw a page with its blocks at new heights (`to` = new top). Blocks are drawn in order of
 * their new position; any that run past the bottom continue on new pages after this one.
 */
function arrangeBlocks(index: number, moves: Move[]) {
  return op("Arrange", undefined, (d) => {
    const page = d.loadPage(index);
    pageFootprint(page); // checks the page can be rearranged
    const src = pagePieces(d, page);
    const known = blocksOf(page).blocks;
    const allLines = known.flatMap((b) => b.lines ?? [[b.top, b.bottom] as [number, number]]);
    const linesFor = (m: Move) => allLines.filter(([t, bt]) => t >= m.top - 1.5 && bt <= m.bottom + 1.5);
    const pads = blockPads(moves);
    const newPages = layOut(d, page, index, moves.map((m) => ({ ...m, src, pad: pads.get(m)!, lines: m.lines ?? linesFor(m) })), src);
    return { newPages };
  });
}

/**
 * Move one block from page `src` to page `dst`. The source page keeps everything else where it
 * was; on the destination its own blocks go to `dstMoves` and the incoming block to `to`.
 */
function moveBlock(src: number, block: Block, dst: number, dstMoves: Move[], to: number) {
  return op("Move to page", undefined, (d) => {
    if (src === dst) throw new Error("Use arrangeBlocks for moves within a page.");
    const sp = d.loadPage(src), dp = d.loadPage(dst);
    const sInfo = blocksOf(sp);
    pageFootprint(dp);
    const sSrc = pagePieces(d, sp);
    const dSrc = pagePieces(d, dp);

    // The block may be one the user split or joined, so work from the page's lines: take the
    // lines inside it, and pad it so the clip never reaches the lines around it.
    const allLines = sInfo.blocks.flatMap((b) => b.lines ?? [[b.top, b.bottom] as [number, number]]);
    const inside = allLines.filter(([t, bt]) => t >= block.top - 1.5 && bt <= block.bottom + 1.5);
    if (!inside.length) throw new Error("That block changed while you were dragging it. Please try again.");
    const match: Block = { top: Math.min(...inside.map((l) => l[0])), bottom: Math.max(...inside.map((l) => l[1])), lines: inside };
    const prevBottom = Math.max(-FAR, ...allLines.filter((l) => l[1] <= match.top + 0.5 && !inside.includes(l)).map((l) => l[1]));
    const nextTop = Math.min(FAR, ...allLines.filter((l) => l[0] >= match.bottom - 0.5 && !inside.includes(l)).map((l) => l[0]));
    const sPad: [number, number] = [Math.min(4, (match.top - prevBottom) / 2), Math.min(4, (nextTop - match.bottom) / 2)];

    // Source: everything except the moved block stays exactly where it was.
    writePieces(d, sp, [...slicePieces(sSrc, -FAR, match.top - sPad[0], 0), ...slicePieces(sSrc, match.bottom + sPad[1], FAR, 0)]);

    // Destination: its blocks where the user left them, plus the incoming block.
    const dPads = blockPads(dstMoves);
    const items: Item[] = [
      ...dstMoves.map((m) => ({ ...m, src: dSrc, pad: dPads.get(m)! })),
      { top: match.top, bottom: match.bottom, to, src: sSrc, pad: sPad, lines: match.lines },
    ];
    const newPages = layOut(d, dp, dst, items, dSrc);
    return { newPages };
  });
}

// ---------------------------------------------------------------- search

function search(needle: string): SearchHit[] {
  const d = requireDoc();
  const hits: SearchHit[] = [];
  if (!needle) return hits;
  const n = d.countPages();
  for (let i = 0; i < n; i++) {
    const res = d.loadPage(i).search(needle, "");
    if (!res.length) continue;
    hits.push({
      page: i,
      rects: res.map((quads) => {
        let r: Rect = [Infinity, Infinity, -Infinity, -Infinity];
        for (const q of quads) {
          const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
          r = [Math.min(r[0], ...xs), Math.min(r[1], ...ys), Math.max(r[2], ...xs), Math.max(r[3], ...ys)];
        }
        return r;
      }),
    });
  }
  return hits;
}

// ---------------------------------------------------------------- stamping (watermark, page numbers, OCR)

function watermark(text: string, opts: { size: number; color: RGB; opacity: number; angle: number }) {
  return op("Watermark", undefined, (d) => {
    const font = base14("sans", true, false);
    const gs = d.addObject({ Type: "ExtGState", ca: opts.opacity, CA: opts.opacity });
    const n = d.countPages();
    for (let i = 0; i < n; i++) {
      const page = d.loadPage(i);
      const b = page.getBounds();
      const width = [...text].reduce((w, ch) => w + font.advanceGlyph(font.encodeCharacter(ch)), 0) * opts.size;
      const rad = (opts.angle * Math.PI) / 180;
      // fz space has y pointing down, so a visual counter-clockwise angle is a negative y component.
      const dir: Point = [Math.cos(rad), -Math.sin(rad)];
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
      const origin: Point = [cx - (dir[0] * width) / 2 - dir[1] * opts.size * 0.35, cy - (dir[1] * width) / 2 + dir[0] * opts.size * 0.35];
      const gsName = addResource(d, page, "ExtGState", "GSEd", gs);
      writeText(d, page, origin, dir, text, font, opts.size, opts.color, `/${gsName} gs`);
    }
  });
}

function pageNumbers(opts: { format: string; size: number; position: "bottom-center" | "bottom-right" | "top-right"; start: number }) {
  return op("Page numbers", undefined, (d) => {
    const font = base14("sans", false, false);
    const n = d.countPages();
    for (let i = 0; i < n; i++) {
      const page = d.loadPage(i);
      const b = page.getBounds();
      const label = opts.format.replace("{n}", String(i + opts.start)).replace("{total}", String(n + opts.start - 1));
      const width = [...label].reduce((w, ch) => w + font.advanceGlyph(font.encodeCharacter(ch)), 0) * opts.size;
      const margin = 28;
      const x = opts.position === "bottom-center" ? (b[0] + b[2] - width) / 2 : b[2] - margin - width;
      const y = opts.position === "top-right" ? b[1] + margin : b[3] - margin;
      writeText(d, page, [x, y], [1, 0], label, font, opts.size, [0.2, 0.2, 0.2]);
    }
  });
}

/** Adds an invisible text layer from OCR so scanned pages become searchable and selectable. */
function addOcrLayer(index: number, words: OcrWord[]) {
  return op("OCR", index, (d) => {
    const page = d.loadPage(index);
    const font = base14("sans", false, false);
    for (const w of words) {
      const [x0, y0, x1, y1] = w.bbox;
      const h = y1 - y0;
      const natural = [...w.text].reduce((s, ch) => s + font.advanceGlyph(font.encodeCharacter(ch)), 0) * h;
      const scaleX = natural > 0 ? (x1 - x0) / natural : 1;
      const inv = fzToPdf(page);
      const o = apply(inv, [x0, y1 - h * 0.2]);
      const name = addResource(d, page, "Font", "FEd", fontRef(d, font));
      const hex = [...w.text].map((ch) => Math.max(0, font.encodeCharacter(ch)).toString(16).padStart(4, "0")).join("");
      const v = applyVec(inv, [1, 0]);
      const up: Point = [-v[1], v[0]];
      appendContent(d, page, `BT 3 Tr /${name} ${num(h)} Tf ${num(scaleX * 100)} Tz ${num(v[0])} ${num(v[1])} ${num(up[0])} ${num(up[1])} ${num(o[0])} ${num(o[1])} Tm <${hex}> Tj ET\n`);
    }
  });
}

// ---------------------------------------------------------------- metadata

const META_KEYS = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"];
function getMetadata(): Record<string, string> {
  const d = requireDoc();
  return Object.fromEntries(META_KEYS.map((k) => [k, d.getMetaData("info:" + k) ?? ""]));
}
function setMetadata(meta: Record<string, string>) {
  return op("Metadata", undefined, (d) => {
    for (const k of META_KEYS) if (k in meta) d.setMetaData("info:" + k, meta[k]);
  });
}

// ---------------------------------------------------------------- saving

function downsampleImages(d: PDFDocument, maxDim: number, quality: number) {
  const count = d.countObjects();
  for (let i = 1; i < count; i++) {
    try {
      const obj = d.newIndirect(i);
      if (!obj.isStream()) continue;
      if (obj.get("Subtype").asName?.() !== "Image") continue;
      if (obj.get("ImageMask").isBoolean() && obj.get("ImageMask").asBoolean()) continue;
      if (!obj.get("Mask").isNull()) continue;
      const rawLen = obj.readRawStream().getLength();
      if (rawLen < 40_000) continue;
      const img = d.loadImage(obj);
      let pix = img.toPixmap();
      const w = pix.getWidth(), h = pix.getHeight();
      const cs = pix.getColorSpace();
      if (!cs) continue;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const nw = Math.max(1, Math.round(w * scale)), nh = Math.max(1, Math.round(h * scale));
      if (cs.getType() !== "RGB" && cs.getType() !== "Gray") pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB);
      if (pix.getAlpha()) pix = pix.convertToColorSpace(pix.getColorSpace()!, false);
      if (scale < 1) pix = pix.warp([[0, 0], [w, 0], [w, h], [0, h]], nw, nh);
      const jpeg = pix.asJPEG(quality);
      if (jpeg.length >= rawLen) continue;
      obj.writeRawStream(jpeg);
      obj.put("Filter", d.newName("DCTDecode"));
      obj.delete("DecodeParms");
      obj.delete("Decode");
      obj.put("Width", pix.getWidth());
      obj.put("Height", pix.getHeight());
      obj.put("BitsPerComponent", 8);
      obj.put("ColorSpace", d.newName(pix.getNumberOfComponents() === 1 ? "DeviceGray" : "DeviceRGB"));
    } catch {
      /* leave images we cannot process untouched */
    }
  }
}

function save(opts: SaveOptions = {}): Uint8Array {
  const d = requireDoc();
  // Work on a copy: garbage collection renumbers objects, which would break the live undo history.
  const copy = new mupdf.PDFDocument(d.saveToBuffer(""));
  if (opts.flatten) copy.bake(true, true);
  const parts = ["garbage=deduplicate", "compress"];
  if (opts.compress && opts.compress !== "none") {
    copy.subsetFonts();
    downsampleImages(copy, opts.compress === "strong" ? 1000 : 1800, opts.compress === "strong" ? 55 : 75);
    parts.push("compress-images", "compress-fonts", "clean");
  }
  if (encrypted && !opts.removePassword && !opts.userPassword && !opts.ownerPassword) {
    // Keep the original protection when saving a file that was opened with a password.
    opts = { ...opts, userPassword: openPassword, ownerPassword: openPassword };
  }
  if (opts.userPassword || opts.ownerPassword) {
    for (const p of [opts.userPassword, opts.ownerPassword]) if (p && p.includes(",")) throw new Error("Passwords cannot contain commas.");
    parts.push("encrypt=aes-256");
    if (opts.userPassword) parts.push(`user-password=${opts.userPassword}`);
    parts.push(`owner-password=${opts.ownerPassword || opts.userPassword}`);
  }
  return copy.saveToBuffer(parts.join(",")).asUint8Array().slice();
}

// ---------------------------------------------------------------- exports

const base = () => docName.replace(/\.pdf$/i, "");

function exportImages(fmt: "png" | "jpg", dpi: number): OutFile[] {
  const d = requireDoc();
  const files: OutFile[] = [];
  const s = dpi / 72;
  for (let i = 0; i < d.countPages(); i++) {
    const pix = d.loadPage(i).toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
    files.push({ name: `${base()}-page-${i + 1}.${fmt}`, data: (fmt === "png" ? pix.asPNG() : pix.asJPEG(90)).slice() });
  }
  return files;
}

function exportText(): OutFile[] {
  const d = requireDoc();
  let text = "";
  for (let i = 0; i < d.countPages(); i++) text += d.loadPage(i).toStructuredText("preserve-whitespace").asText() + "\f\n";
  return [{ name: `${base()}.txt`, data: new TextEncoder().encode(text) }];
}

function exportHtml(): OutFile[] {
  const d = requireDoc();
  let body = "";
  for (let i = 0; i < d.countPages(); i++) body += d.loadPage(i).toStructuredText("preserve-images").asHTML(i);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${base()}</title><style>body{background:#eee}div[id^=page]{background:#fff;margin:16px auto;box-shadow:0 1px 4px #0003}</style></head><body>${body}</body></html>`;
  return [{ name: `${base()}.html`, data: new TextEncoder().encode(html) }];
}

function exportSvg(): OutFile[] {
  const d = requireDoc();
  const files: OutFile[] = [];
  for (let i = 0; i < d.countPages(); i++) {
    const page = d.loadPage(i);
    const buf = new mupdf.Buffer();
    const w = new mupdf.DocumentWriter(buf, "svg", "text=text");
    const dev = w.beginPage(page.getBounds());
    page.run(dev, mupdf.Matrix.identity);
    w.endPage();
    w.close();
    files.push({ name: `${base()}-page-${i + 1}.svg`, data: buf.asUint8Array().slice() });
  }
  return files;
}

function hex(c: RGB) {
  return c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
}

/** Structured content for building a Word file on the main thread. */
function docxModel(): DocxPage[] {
  const d = requireDoc();
  const pages: DocxPage[] = [];
  for (let i = 0; i < d.countPages(); i++) {
    const page = d.loadPage(i);
    const b = page.getBounds();
    const blocks: DocxBlock[] = [];
    let para: DocxRun[] = [];
    let indent = 0;
    let lastLineBottom = 0;
    let lastSize = 0;
    let runKey = "";
    const pushRun = (text: string, r: Omit<DocxRun, "text">) => {
      const key = JSON.stringify(r);
      if (key === runKey && para.length) para[para.length - 1].text += text;
      else para.push({ text, ...r });
      runKey = key;
    };
    const flush = () => {
      if (para.some((r) => r.text.trim())) blocks.push({ type: "p", runs: para, indent });
      para = [];
      runKey = "";
    };
    page.toStructuredText("preserve-images,preserve-whitespace").walk({
      onImageBlock(bbox, _t, image) {
        flush();
        try {
          blocks.push({ type: "img", png: image.toPixmap().asPNG().slice(), width: bbox[2] - bbox[0], height: bbox[3] - bbox[1] });
        } catch { /* skip images we cannot decode */ }
      },
      beginTextBlock() {
        flush();
        lastLineBottom = 0;
      },
      beginLine(bbox) {
        // Lines in the same block become one paragraph, unless there is a clear vertical gap.
        if (para.length && lastLineBottom && bbox[1] - lastLineBottom > lastSize * 0.9) flush();
        if (!para.length) indent = Math.max(0, bbox[0] - b[0] - 72);
        else if (para.length && !para[para.length - 1].text.endsWith(" ")) para[para.length - 1].text += " ";
        lastLineBottom = bbox[3];
      },
      onChar(c, _o, font, size, _q, color) {
        const t = fontTraits(font);
        lastSize = size;
        pushRun(c, {
          size: Math.round(size * 2) / 2, bold: t.bold, italic: t.italic, color: hex(toRGB(color as number[])),
          font: t.mono ? "Courier New" : t.serif ? "Times New Roman" : "Arial",
        });
      },
      endTextBlock() {
        flush();
      },
    });
    flush();
    pages.push({ width: b[2] - b[0], height: b[3] - b[1], blocks });
  }
  return pages;
}

// ---------------------------------------------------------------- undo / redo

function undo() {
  const prev = undoStack.pop();
  if (prev) {
    redoStack.push(snapshot());
    load(prev);
  }
  return info();
}
function redo() {
  const next = redoStack.pop();
  if (next) {
    undoStack.push(snapshot());
    load(next);
  }
  return info();
}

/** The document as it is now, for keeping across page reloads (never for encrypted files). */
function sessionBytes(): Uint8Array | null {
  return encrypted ? null : snapshot();
}

/** Change the file name used for downloads. */
function rename(name: string): DocInfo {
  const clean = name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\.pdf$/i, "");
  docName = (clean || "document") + ".pdf";
  return info();
}

// ---------------------------------------------------------------- RPC

const api = {
  open, newBlank, info, render, getTextLines, editLine, addText, whiteout, redact, insertImage,
  addAnnot, listAnnots, deleteAnnot, listWidgets, setWidget, rotatePages, deletePages, reorder,
  insertBlank, duplicatePage, mergeIn, extract, search, watermark, pageNumbers, addOcrLayer,
  getMetadata, setMetadata, save, exportImages, exportText, exportHtml, exportSvg, docxModel,
  anyToPdf, undo, redo, rename, addNote, updateNote, spaceCuts, insertSpace, pageBlocks, arrangeBlocks, moveBlock, sessionBytes, setKeepFooters,
};
export type WorkerApi = typeof api;

function transferables(value: unknown, out: Transferable[] = [], depth = 0): Transferable[] {
  if (depth > 4 || !value || typeof value !== "object") return out;
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer && !out.includes(value.buffer)) out.push(value.buffer);
    return out;
  }
  for (const v of Object.values(value)) transferables(v, out, depth + 1);
  return out;
}

self.onmessage = (e: MessageEvent<{ id: number; method: keyof WorkerApi; args: unknown[] }>) => {
  const { id, method, args } = e.data;
  try {
    const fn = api[method] as (...a: unknown[]) => unknown;
    const result = fn(...args);
    (self as unknown as Worker).postMessage({ id, result }, transferables(result));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    (self as unknown as Worker).postMessage({ id, error: message });
  }
};
(self as unknown as Worker).postMessage({ ready: true });
