import {
  ArrowLeft, FileArchive, FileCode2, FileImage, FileLock2, FileText, FileType2, Files, Hash, Info, Layers,
  LockOpen, ScanText, Scissors, Stamp, Combine, type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { buildDocx, download, downloadFiles, ocr, OPENABLE, pickFiles, readFile } from "../lib/files";
import { pdf } from "../pdf/client";
import type { DocInfo } from "../pdf/types";
import { hexToRgb } from "../tools";
import { Modal } from "./Modal";
import { track } from "../lib/analytics";

interface Props {
  doc: DocInfo;
  initial?: ToolId;
  onClose: () => void;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
  setBusy: (msg: string | null) => void;
  toast: (msg: string) => void;
  openNew: (bytes: Uint8Array, name: string) => Promise<void>;
}

export type ToolId =
  | "word" | "images" | "text" | "html" | "svg" | "topdf" | "merge" | "split" | "compress" | "protect" | "unlock"
  | "watermark" | "numbers" | "ocr" | "flatten" | "meta";

const TOOLS: { group: string; items: { id: ToolId; label: string; desc: string; icon: LucideIcon }[] }[] = [
  {
    group: "Convert from PDF",
    items: [
      { id: "word", label: "PDF to Word", desc: "Editable .docx with text, styles and images", icon: FileType2 },
      { id: "images", label: "PDF to images", desc: "Each page as PNG or JPG", icon: FileImage },
      { id: "text", label: "PDF to text", desc: "Plain .txt", icon: FileText },
      { id: "html", label: "PDF to HTML", desc: "Web page", icon: FileCode2 },
      { id: "svg", label: "PDF to SVG", desc: "Vector page images", icon: FileCode2 },
    ],
  },
  {
    group: "Create & organise",
    items: [
      { id: "topdf", label: "Files to PDF", desc: "Images, Word, Excel, PowerPoint, EPUB, HTML, TXT", icon: Files },
      { id: "merge", label: "Merge PDFs", desc: "Append other files to this one", icon: Combine },
      { id: "split", label: "Split PDF", desc: "By page ranges or every N pages", icon: Scissors },
    ],
  },
  {
    group: "Optimise & secure",
    items: [
      { id: "compress", label: "Compress", desc: "Shrink images and fonts", icon: FileArchive },
      { id: "protect", label: "Password protect", desc: "AES-256 encryption", icon: FileLock2 },
      { id: "unlock", label: "Remove password", desc: "Save an unlocked copy", icon: LockOpen },
      { id: "flatten", label: "Flatten", desc: "Merge annotations & forms into the page", icon: Layers },
    ],
  },
  {
    group: "Stamp & recognise",
    items: [
      { id: "watermark", label: "Watermark", desc: "Text across every page", icon: Stamp },
      { id: "numbers", label: "Page numbers", desc: "Add numbering", icon: Hash },
      { id: "ocr", label: "OCR", desc: "Make scanned pages searchable", icon: ScanText },
      { id: "meta", label: "Document properties", desc: "Title, author, keywords", icon: Info },
    ],
  },
];

export function ToolsDialog(p: Props) {
  const [tool, setTool] = useState<ToolId | null>(p.initial ?? null);
  const item = TOOLS.flatMap((g) => g.items).find((t) => t.id === tool);
  const base = p.doc.name.replace(/\.pdf$/i, "");

  const job = async (label: string, fn: () => Promise<void>) => {
    p.setBusy(label);
    try {
      await fn();
      track(`tool-${tool ?? "unknown"}`);
    } catch (e) {
      p.toast(e instanceof Error ? e.message : String(e));
    } finally {
      p.setBusy(null);
    }
  };

  return (
    <Modal title={item ? item.label : "All tools"} onClose={p.onClose} wide>
      {!tool && TOOLS.map((g) => (
        <section key={g.group} className="tool-group">
          <h3>{g.group}</h3>
          <div className="tool-grid">
            {g.items.map((t) => (
              <button key={t.id} className="tool-card" onClick={() => setTool(t.id)}>
                <t.icon size={22} />
                <b>{t.label}</b>
                <span>{t.desc}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {tool && (
        <div className="tool-form">
          {!p.initial && <button className="link back" onClick={() => setTool(null)}><ArrowLeft size={14} /> All tools</button>}
          <ToolForm id={tool} {...p} base={base} job={job} />
        </div>
      )}
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function ToolForm(props: Props & { id: ToolId; base: string; job: (l: string, fn: () => Promise<void>) => Promise<void> }) {
  const { id, base, job, doc, run, toast, onClose } = props;
  const [fmt, setFmt] = useState<"png" | "jpg">("png");
  const [dpi, setDpi] = useState(150);
  const [ranges, setRanges] = useState("");
  const [every, setEvery] = useState(1);
  const [level, setLevel] = useState<"light" | "strong">("light");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [owner, setOwner] = useState("");
  const [wm, setWm] = useState({ text: "CONFIDENTIAL", size: 60, color: "#888888", opacity: 0.25, angle: 45 });
  const [num, setNum] = useState({ format: "Page {n} of {total}", size: 10, position: "bottom-center" as const, start: 1 });
  const [lang, setLang] = useState("eng");
  const [meta, setMeta] = useState<Record<string, string> | null>(null);
  const [combine, setCombine] = useState(true);
  const n = doc.pages.length;

  useEffect(() => { if (id === "meta") pdf.getMetadata().then(setMeta); }, [id]);

  switch (id) {
    case "word":
      return (
        <>
          <p>Builds an editable Word file from the PDF's text (with fonts, sizes, bold/italic and colours) and images. Complex layouts such as columns and tables come out as flowing paragraphs. Every PDF-to-Word converter has this limit.</p>
          <button className="primary" onClick={() => job("Converting to Word", async () => buildDocx(await pdf.docxModel(), `${base}.docx`))}>Download .docx</button>
        </>
      );
    case "images":
      return (
        <>
          <div className="row">
            <Field label="Format"><select value={fmt} onChange={(e) => setFmt(e.target.value as "png" | "jpg")}><option value="png">PNG</option><option value="jpg">JPG</option></select></Field>
            <Field label="Resolution"><select value={dpi} onChange={(e) => setDpi(+e.target.value)}>{[72, 150, 300, 600].map((d) => <option key={d} value={d}>{d} DPI</option>)}</select></Field>
          </div>
          <button className="primary" onClick={() => job("Rendering pages", async () => downloadFiles(await pdf.exportImages(fmt, dpi), `${base}-images.zip`))}>Download {n > 1 ? "zip" : fmt.toUpperCase()}</button>
        </>
      );
    case "text":
      return <button className="primary" onClick={() => job("Extracting text", async () => downloadFiles(await pdf.exportText(), ""))}>Download .txt</button>;
    case "html":
      return <button className="primary" onClick={() => job("Converting", async () => downloadFiles(await pdf.exportHtml(), ""))}>Download .html</button>;
    case "svg":
      return <button className="primary" onClick={() => job("Converting", async () => downloadFiles(await pdf.exportSvg(), `${base}-svg.zip`))}>Download {n > 1 ? "zip" : ".svg"}</button>;
    case "topdf":
      return (
        <>
          <p>Choose images, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), EPUB, XPS, HTML or text files. Office files are converted by MuPDF and keep text and basic formatting; complex Office layouts may shift.</p>
          <label className="check"><input type="checkbox" checked={combine} onChange={(e) => setCombine(e.target.checked)} /> Combine into one PDF and open it here</label>
          <button className="primary" onClick={async () => {
            const files = await pickFiles(OPENABLE, true);
            if (!files.length) return;
            await job("Converting to PDF", async () => {
              const pdfs = [];
              for (const f of files) pdfs.push({ name: f.name.replace(/\.[^.]+$/, "") + ".pdf", data: await pdf.anyToPdf(await readFile(f), f.name) });
              if (!combine) return downloadFiles(pdfs, "converted.zip");
              await props.openNew(pdfs[0].data, pdfs[0].name);
              for (const extra of pdfs.slice(1)) await pdf.mergeIn(extra.data, extra.name, -1);
              await run(async () => {});
              onClose();
            });
          }}>Choose files…</button>
        </>
      );
    case "merge":
      return (
        <>
          <p>Pick one or more files. They are added after the last page, in the order you select them. Images and Office files are converted first.</p>
          <button className="primary" onClick={async () => {
            const files = await pickFiles(OPENABLE, true);
            if (!files.length) return;
            const ok = await run(async () => { for (const f of files) await pdf.mergeIn(await readFile(f), f.name, -1); }, "Merging");
            if (ok) { toast(`Added ${files.length} file(s).`); onClose(); }
          }}>Choose files to add…</button>
        </>
      );
    case "split":
      return (
        <>
          <Field label={`Page ranges (1–${n}), one file per range`}>
            <input className="full" placeholder="e.g. 1-3, 4, 5-8" value={ranges} onChange={(e) => setRanges(e.target.value)} />
          </Field>
          <p className="hint">Leave empty to split every N pages:</p>
          <Field label="Pages per file"><input type="number" min={1} max={n} value={every} onChange={(e) => setEvery(Math.max(1, +e.target.value))} /></Field>
          <button className="primary" onClick={() => job("Splitting", async () => {
            const groups = ranges.trim() ? parseRanges(ranges, n) : Array.from({ length: Math.ceil(n / every) }, (_, k) =>
              Array.from({ length: Math.min(every, n - k * every) }, (_, j) => k * every + j));
            if (!groups.length) throw new Error("Couldn't read those page ranges.");
            const files = [];
            for (const g of groups) files.push({ name: `${base}-p${g[0] + 1}${g.length > 1 ? "-" + (g[g.length - 1] + 1) : ""}.pdf`, data: await pdf.extract(g) });
            downloadFiles(files, `${base}-split.zip`);
          })}>Split & download</button>
        </>
      );
    case "compress":
      return (
        <>
          <div className="seg">
            <button className={level === "light" ? "on" : ""} onClick={() => setLevel("light")}>Balanced</button>
            <button className={level === "strong" ? "on" : ""} onClick={() => setLevel("strong")}>Smallest</button>
          </div>
          <p className="hint">Balanced keeps images sharp (max 1800 px, JPEG 75). Smallest uses 1000 px, JPEG 55. Fonts are subset and duplicate objects removed.</p>
          <button className="primary" onClick={() => job("Compressing", async () => {
            const before = (await pdf.save({})).length;
            const out = await pdf.save({ compress: level });
            download(`${base}-compressed.pdf`, out, "application/pdf");
            toast(`${fmtSize(before)} → ${fmtSize(out.length)} (${Math.round((1 - out.length / before) * 100)}% smaller)`);
          })}>Compress & download</button>
        </>
      );
    case "protect":
      return (
        <>
          <Field label="Password to open"><input type="password" className="full" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Field label="Repeat password"><input type="password" className="full" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
          <Field label="Owner password (optional, controls permissions)"><input type="password" className="full" value={owner} onChange={(e) => setOwner(e.target.value)} /></Field>
          <button className="primary" disabled={!pw || pw !== pw2} onClick={() => job("Encrypting", async () => {
            download(`${base}-protected.pdf`, await pdf.save({ userPassword: pw, ownerPassword: owner || pw }), "application/pdf");
          })}>Encrypt & download</button>
          {pw && pw2 && pw !== pw2 && <p className="error">Passwords don't match.</p>}
        </>
      );
    case "unlock":
      return (
        <>
          <p>{doc.encrypted ? "You opened this file with its password. The copy you download will open without one." : "This file isn't password protected. To unlock a protected file, open it here with its password first."}</p>
          <button className="primary" disabled={!doc.encrypted} onClick={() => job("Saving", async () => download(`${base}-unlocked.pdf`, await pdf.save({ removePassword: true }), "application/pdf"))}>Download unlocked copy</button>
        </>
      );
    case "flatten":
      return (
        <>
          <p>Merges annotations, signatures and form fields into the page so they can't be changed or removed in other viewers.</p>
          <button className="primary" onClick={() => job("Flattening", async () => download(`${base}-flattened.pdf`, await pdf.save({ flatten: true }), "application/pdf"))}>Download flattened copy</button>
        </>
      );
    case "watermark":
      return (
        <>
          <Field label="Text"><input className="full" value={wm.text} onChange={(e) => setWm({ ...wm, text: e.target.value })} /></Field>
          <div className="row">
            <Field label="Size"><input type="number" value={wm.size} onChange={(e) => setWm({ ...wm, size: +e.target.value })} /></Field>
            <Field label="Angle"><input type="number" value={wm.angle} onChange={(e) => setWm({ ...wm, angle: +e.target.value })} /></Field>
            <Field label="Opacity"><input type="range" min={0.05} max={1} step={0.05} value={wm.opacity} onChange={(e) => setWm({ ...wm, opacity: +e.target.value })} /></Field>
            <Field label="Colour"><input type="color" value={wm.color} onChange={(e) => setWm({ ...wm, color: e.target.value })} /></Field>
          </div>
          <button className="primary" disabled={!wm.text.trim()} onClick={async () => {
            if (await run(() => pdf.watermark(wm.text, { size: wm.size, color: hexToRgb(wm.color), opacity: wm.opacity, angle: wm.angle }), "Adding watermark")) onClose();
          }}>Add to all pages</button>
        </>
      );
    case "numbers":
      return (
        <>
          <Field label="Format ({n} = page, {total} = count)"><input className="full" value={num.format} onChange={(e) => setNum({ ...num, format: e.target.value })} /></Field>
          <div className="row">
            <Field label="Position"><select value={num.position} onChange={(e) => setNum({ ...num, position: e.target.value as typeof num.position })}>
              <option value="bottom-center">Bottom centre</option><option value="bottom-right">Bottom right</option><option value="top-right">Top right</option>
            </select></Field>
            <Field label="Size"><input type="number" value={num.size} onChange={(e) => setNum({ ...num, size: +e.target.value })} /></Field>
            <Field label="Start at"><input type="number" value={num.start} onChange={(e) => setNum({ ...num, start: +e.target.value })} /></Field>
          </div>
          <button className="primary" onClick={async () => { if (await run(() => pdf.pageNumbers(num), "Numbering pages")) onClose(); }}>Add page numbers</button>
        </>
      );
    case "ocr":
      return (
        <>
          <p>Recognises text on scanned pages and adds an invisible text layer, so you can search, select and copy it. The first run downloads the OCR engine (about 15 MB) and language data.</p>
          <Field label="Language"><select value={lang} onChange={(e) => setLang(e.target.value)}>
            {[["eng", "English"], ["fra", "French"], ["deu", "German"], ["spa", "Spanish"], ["ita", "Italian"], ["por", "Portuguese"], ["ara", "Arabic"], ["hin", "Hindi"], ["urd", "Urdu"], ["chi_sim", "Chinese (simplified)"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></Field>
          <p className="hint">Only Latin-script text can be written into the hidden layer with the built-in fonts. Other scripts are recognised but may not be searchable.</p>
          <button className="primary" onClick={() => job("Running OCR", async () => {
            let added = 0;
            for (let i = 0; i < n; i++) {
              props.setBusy(`OCR: page ${i + 1} of ${n}`);
              const scale = 300 / 72;
              const r = await pdf.render(i, scale);
              const words = await ocr(r.pixels, r.width, r.height, scale, lang);
              if (words.length) { await pdf.addOcrLayer(i, words); added += words.length; }
            }
            await run(async () => {});
            toast(`OCR finished: ${added} words recognised.`);
            onClose();
          })}>Run OCR on all {n} pages</button>
        </>
      );
    case "meta":
      return meta ? (
        <>
          {Object.keys(meta).map((k) => (
            <Field key={k} label={k}><input className="full" value={meta[k]} onChange={(e) => setMeta({ ...meta, [k]: e.target.value })} /></Field>
          ))}
          <button className="primary" onClick={async () => { if (await run(() => pdf.setMetadata(meta))) { toast("Properties updated."); onClose(); } }}>Save properties</button>
        </>
      ) : <p>Loading…</p>;
  }
}

function parseRanges(s: string, n: number): number[][] {
  const out: number[][] = [];
  for (const part of s.split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*(?:-\s*(\d+|end))?$/i);
    if (!m) return [];
    const a = +m[1], b = m[2] ? (m[2].toLowerCase() === "end" ? n : +m[2]) : a;
    if (a < 1 || b > n || a > b) return [];
    out.push(Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k));
  }
  return out;
}

function fmtSize(b: number) {
  return b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.round(b / 1e3) + " KB";
}
