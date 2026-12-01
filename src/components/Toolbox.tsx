import {
  ArrowUpDown, Combine, Eraser, FileArchive, FileImage, FileInput, FileLock2, FileText, FileType2, Hash, Highlighter,
  Image as ImageIcon, MoveUpRight, PenTool, RotateCw, ScanText, Scissors, ShieldOff, Signature, SquarePen, Stamp,
  StickyNote, Strikethrough, TextCursorInput, Type, type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface Tool { icon: LucideIcon; name: string; note: string }
interface Drawer { id: string; label: string; tools: Tool[] }

const DRAWERS: Drawer[] = [
  { id: "edit", label: "Edit", tools: [
    { icon: SquarePen, name: "Edit text", note: "Retype words already there" },
    { icon: Type, name: "Add text", note: "Type anywhere on a page" },
    { icon: ImageIcon, name: "Images", note: "Place photos and logos" },
    { icon: Eraser, name: "Whiteout", note: "Cover anything up" },
  ] },
  { id: "sign", label: "Sign & fill", tools: [
    { icon: Signature, name: "Signature", note: "Draw, type or upload" },
    { icon: TextCursorInput, name: "Form fields", note: "Fill in, tick, choose" },
    { icon: StickyNote, name: "Sticky notes", note: "Leave a comment" },
  ] },
  { id: "markup", label: "Mark up", tools: [
    { icon: Highlighter, name: "Highlight", note: "Any colour you like" },
    { icon: Strikethrough, name: "Underline & strike", note: "Mark changes clearly" },
    { icon: PenTool, name: "Pen", note: "Draw freely" },
    { icon: MoveUpRight, name: "Shapes & arrows", note: "Boxes, circles, lines" },
  ] },
  { id: "pages", label: "Pages", tools: [
    { icon: ArrowUpDown, name: "Reorder", note: "Drag the thumbnails" },
    { icon: Combine, name: "Merge", note: "Join several files" },
    { icon: Scissors, name: "Split & extract", note: "Pull pages out" },
    { icon: RotateCw, name: "Rotate & delete", note: "Fix sideways scans" },
  ] },
  { id: "convert", label: "Convert", tools: [
    { icon: FileType2, name: "PDF to Word", note: "Editable .docx" },
    { icon: FileImage, name: "PDF to images", note: "PNG or JPG pages" },
    { icon: FileText, name: "PDF to text", note: "Also HTML and SVG" },
    { icon: FileInput, name: "Anything to PDF", note: "Word, Excel, slides, images" },
  ] },
  { id: "finish", label: "Protect & finish", tools: [
    { icon: FileLock2, name: "Password", note: "AES-256 lock" },
    { icon: ShieldOff, name: "Redact", note: "Remove for good" },
    { icon: FileArchive, name: "Compress", note: "Smaller for email" },
    { icon: Stamp, name: "Watermark", note: "Stamp every page" },
    { icon: Hash, name: "Page numbers", note: "Any format" },
    { icon: ScanText, name: "OCR", note: "Make scans searchable" },
  ] },
];

/** The feature list as a set of folder tabs, one drawer of tools at a time. */
export function Toolbox() {
  const [active, setActive] = useState(DRAWERS[0].id);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const drawer = DRAWERS.find((d) => d.id === active)!;

  // On narrow screens the tabs scroll sideways; keep the chosen one in view.
  useEffect(() => {
    const el = tabs.current[DRAWERS.findIndex((d) => d.id === active)];
    const row = el?.parentElement;
    if (!el || !row) return;
    const left = el.offsetLeft - row.offsetLeft, right = left + el.offsetWidth;
    if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: left - 12, behavior: "smooth" });
  }, [active]);

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const j = (next + DRAWERS.length) % DRAWERS.length;
    setActive(DRAWERS[j].id);
    tabs.current[j]?.focus();
  };

  return (
    <div className="toolbox">
      <div className="folder-tabs" role="tablist" aria-label="Features">
        {DRAWERS.map((d, i) => (
          <button key={d.id} ref={(el) => { tabs.current[i] = el; }} role="tab" id={`tab-${d.id}`}
            aria-selected={d.id === active} aria-controls="toolbox-panel" tabIndex={d.id === active ? 0 : -1}
            className={d.id === active ? "on" : ""} onClick={() => setActive(d.id)} onKeyDown={(e) => onKey(e, i)}>
            {d.label}
          </button>
        ))}
      </div>
      <div className="folder" role="tabpanel" id="toolbox-panel" aria-labelledby={`tab-${active}`}>
        <ul className="folder-tools" key={active}>
          {drawer.tools.map((t) => (
            <li key={t.name}>
              <t.icon size={22} strokeWidth={1.75} />
              <div><b>{t.name}</b><span>{t.note}</span></div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
