import { zipSync } from "fflate";
import type { DocxPage, OcrWord, OutFile } from "../pdf/types";

export function download(name: string, data: Uint8Array | Blob, mime = "application/octet-stream") {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Download one file directly, or several as a zip. */
export function downloadFiles(files: OutFile[], zipName: string) {
  if (files.length === 1) return download(files[0].name, files[0].data);
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.name] = f.data;
  download(zipName, zipSync(entries, { level: 0 }), "application/zip");
}

export async function readFile(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve(input.files ? [...input.files] : []);
    input.click();
  });
}

export const OPENABLE =
  ".pdf,.png,.jpg,.jpeg,.gif,.bmp,.tif,.tiff,.webp,.svg,.epub,.xps,.oxps,.cbz,.fb2,.html,.htm,.xhtml,.txt,.docx,.xlsx,.pptx";

/** Build a .docx from the text and images MuPDF extracted. Layout is approximate, as with any PDF-to-Word tool. */
export async function buildDocx(pages: DocxPage[], name: string) {
  const { Document, Packer, Paragraph, TextRun, ImageRun, PageBreak } = await import("docx");
  const children: InstanceType<typeof Paragraph>[] = [];
  pages.forEach((page, pi) => {
    const maxW = page.width - 144;
    for (const block of page.blocks) {
      if (block.type === "img") {
        const scale = Math.min(1, maxW / block.width);
        children.push(new Paragraph({
          children: [new ImageRun({
            type: "png", data: block.png,
            transformation: { width: (block.width * scale * 96) / 72, height: (block.height * scale * 96) / 72 },
          })],
        }));
      } else {
        children.push(new Paragraph({
          indent: block.indent > 4 ? { left: Math.round(block.indent * 20) } : undefined,
          spacing: { after: 120 },
          children: block.runs.map((r) => new TextRun({
            text: r.text, size: Math.round(r.size * 2), bold: r.bold, italics: r.italic, color: r.color, font: r.font,
          })),
        }));
      }
    }
    if (pi < pages.length - 1) children.push(new Paragraph({ children: [new PageBreak()] }));
  });
  const first = pages[0] ?? { width: 612, height: 792 };
  const doc = new Document({
    sections: [{
      properties: { page: { size: { width: first.width * 20, height: first.height * 20 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      children,
    }],
  });
  download(name, await Packer.toBlob(doc));
}

let ocrWorker: Promise<import("tesseract.js").Worker> | null = null;

/** Recognise words on a rendered page. Returns boxes in PDF points. */
export async function ocr(pixels: Uint8ClampedArray, width: number, height: number, scale: number, lang = "eng"): Promise<OcrWord[]> {
  if (!ocrWorker) ocrWorker = import("tesseract.js").then((t) => t.createWorker(lang));
  const worker = await ocrWorker;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.putImageData(new ImageData(pixels as ImageDataArray, width, height), 0, 0);
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const words: OcrWord[] = [];
  for (const b of data.blocks ?? [])
    for (const p of b.paragraphs)
      for (const l of p.lines)
        for (const w of l.words)
          if (w.text.trim() && w.confidence > 30)
            words.push({ text: w.text, bbox: [w.bbox.x0 / scale, w.bbox.y0 / scale, w.bbox.x1 / scale, w.bbox.y1 / scale] });
  return words;
}
