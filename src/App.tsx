import {
  ArrowRight, Circle, Download, Eraser, FolderOpen, Highlighter, Image as ImageIcon, LayoutGrid,
  Minus, MousePointer2, MoveUpRight, PenLine, PenTool, Plus, Printer, Redo2, Search, ShieldOff, Signature,
  Square, SquarePen, StickyNote, Strikethrough, TextCursorInput, Type, Underline, Undo2, X, type LucideIcon,
  Moon, Sun, BetweenHorizontalStart, MoveVertical, PanelLeft,
} from "lucide-react";
import "@fontsource-variable/fraunces/soft.css";
import "@fontsource-variable/fraunces/soft-italic.css";
import "@fontsource-variable/nunito";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import { PasswordPrompt, SaveDialog } from "./components/Modal";
import { isDraggingBlock } from "./components/BlockArranger";
import { EditDemo } from "./components/EditDemo";
import { Toolbox } from "./components/Toolbox";
import { NOTE_COLORS } from "./components/NoteEditor";
import { PageView, type PendingImage } from "./components/PageView";
import { Sidebar } from "./components/Sidebar";
import { SignaturePad } from "./components/SignaturePad";
import { ToolsDialog, type ToolId } from "./components/ToolsDialog";
import { initAnalytics, track } from "./lib/analytics";
import { download, OPENABLE, pickFiles, readFile } from "./lib/files";
import { clearSession, loadSession, saveSession } from "./lib/session";
import { pdf, warmUp } from "./pdf/client";
import type { DocInfo, Rect, SearchHit } from "./pdf/types";
import { defaultOptions, rgbToHex, type Tool, type ToolOptions } from "./tools";

const TOOLBAR: ({ id: Tool; label: string; icon: LucideIcon; key?: string } | "sep")[] = [
  { id: "select", label: "Select & delete annotations", icon: MousePointer2, key: "v" },
  { id: "editText", label: "Edit existing text", icon: SquarePen, key: "e" },
  { id: "addText", label: "Add text", icon: Type, key: "t" },
  "sep",
  { id: "highlight", label: "Highlight text", icon: Highlighter, key: "h" },
  { id: "underline", label: "Underline text", icon: Underline, key: "u" },
  { id: "strikeout", label: "Strike out text", icon: Strikethrough, key: "s" },
  "sep",
  { id: "ink", label: "Draw", icon: PenTool, key: "d" },
  { id: "rect", label: "Rectangle", icon: Square, key: "r" },
  { id: "ellipse", label: "Ellipse", icon: Circle, key: "o" },
  { id: "line", label: "Line", icon: Minus, key: "l" },
  { id: "arrow", label: "Arrow", icon: MoveUpRight, key: "a" },
  { id: "note", label: "Sticky note", icon: StickyNote, key: "n" },
  "sep",
  { id: "image", label: "Insert image", icon: ImageIcon, key: "i" },
  { id: "signature", label: "Sign", icon: Signature, key: "g" },
  { id: "forms", label: "Fill form fields", icon: TextCursorInput, key: "f" },
  { id: "space", label: "Add answer space", icon: BetweenHorizontalStart, key: "b" },
  { id: "arrange", label: "Move questions and paragraphs", icon: MoveVertical, key: "m" },
  "sep",
  { id: "whiteout", label: "Whiteout (cover area)", icon: Eraser, key: "w" },
  { id: "redact", label: "Redact (permanently remove content)", icon: ShieldOff, key: "x" },
];

const HINTS: Partial<Record<Tool, string>> = {
  editText: "Click any line of text to edit it. The original text is removed and yours is written in the same font when possible. Enter applies, Shift+Enter adds a line.",
  addText: "Click where the text should start.",
  highlight: "Drag across the text to highlight.",
  underline: "Drag across the text to underline.",
  strikeout: "Drag across the text to strike out.",
  ink: "Draw freely on the page.",
  note: "Click to place a note and start typing, or drag across to choose its width. With the Select tool you can move, edit or delete notes.",
  image: "Click or drag on the page to place the image.",
  signature: "Click or drag on the page to place your signature.",
  forms: "Type into the highlighted fields. Values are saved into the PDF.",
  whiteout: "Drag a box to cover content with white.",
  redact: "Drag a box. Everything under it is permanently removed: text, images and graphics.",
  select: "Click an annotation to select it. Drag sticky notes to move them; double-click to edit.",
  arrange: "Drag a question or paragraph up or down. Others only move if they'd overlap; drop it above another to reorder. Arrow keys nudge.",
  space: "Hover between questions and click to open up blank space (hold Shift to pick any line). Anything that no longer fits moves onto a new page.",
};

const EMPTY_DOC: DocInfo = { name: "document.pdf", pages: [], outline: [], canUndo: false, canRedo: false, encrypted: false, version: 0 };

export default function App() {
  const [doc, setDoc] = useState<DocInfo | null>(null);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<Tool>("editText");
  const [opts, setOpts] = useState<ToolOptions>(() => {
    let keepFooters = true;
    try { keepFooters = localStorage.getItem("keepFooters") !== "off"; } catch { /* storage blocked */ }
    return { ...defaultOptions, keepFooters };
  });
  // Tell the engine whether page numbers stay put (and remember the choice).
  useEffect(() => {
    pdf.setKeepFooters(opts.keepFooters).catch(() => {});
    try { localStorage.setItem("keepFooters", opts.keepFooters ? "on" : "off"); } catch { /* storage blocked */ }
  }, [opts.keepFooters]);
  const [busy, setBusy] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeHit, setActiveHit] = useState(0);
  const [pending, setPending] = useState<PendingImage | null>(null);
  const [sigOpen, setSigOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState<ToolId | true | null>(null);
  const [pwPrompt, setPwPrompt] = useState<{ bytes: Uint8Array; name: string; wrong: boolean } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pagesOpen, setPagesOpen] = useState(() => {
    try { const v = localStorage.getItem("pagesPanel"); if (v) return v === "open"; } catch { /* storage blocked */ }
    return window.innerWidth > 1000;
  });
  useEffect(() => { try { localStorage.setItem("pagesPanel", pagesOpen ? "open" : "closed"); } catch { /* storage blocked */ } }, [pagesOpen]);
  // A short tip about the chosen tool, shown briefly at the bottom of the page area.
  const [hintFor, setHintFor] = useState<Tool | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try { return localStorage.getItem("theme") === "dark" ? "dark" : "light"; } catch { return "light"; }
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const savePending = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setHintFor(tool);
    const t = setTimeout(() => setHintFor(null), 7000);
    return () => clearTimeout(t);
  }, [tool]);
  useEffect(() => { warmUp().catch((e) => setToastMsg(e.message)); initAnalytics(); }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#1f1813" : "#f6efe3");
    try { localStorage.setItem("theme", theme); } catch { /* storage may be blocked */ }
  }, [theme]);
  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 6000);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const scale = zoom * (96 / 72);

  const refresh = useCallback(async () => {
    const info = await pdf.info();
    setDoc(info);
    setCurrent((c) => Math.min(c, info.pages.length - 1));
    setSelected((s) => s.filter((i) => i < info.pages.length));
    return info;
  }, []);

  const run = useCallback(async (fn: () => Promise<unknown>, label?: string) => {
    if (label) setBusy(label);
    try {
      await fn();
      return true;
    } catch (e) {
      setToastMsg(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      await refresh().catch(() => {});
      setBusy(null);
    }
  }, [refresh]);

  const fitWidth = useCallback((info: DocInfo) => {
    const el = scrollRef.current;
    if (!el || !info.pages.length) return;
    const w = Math.max(...info.pages.map((p) => p.width));
    setZoom(Math.min(2, Math.max(0.25, (el.clientWidth - 64) / (w * (96 / 72)))));
  }, []);

  const openBytes = useCallback(async (bytes: Uint8Array, name: string, password?: string, restored = false) => {
    setBusy(restored ? "Reopening your document" : `Opening ${name}`);
    try {
      const res = await pdf.open(bytes, name, password);
      if ("needsPassword" in res) {
        setPwPrompt({ bytes, name, wrong: !!password });
        return;
      }
      setPwPrompt(null);
      if (restored) setToastMsg("Picked up where you left off.");
      else track(name.toLowerCase().endsWith(".pdf") ? "open-pdf" : "open-other-file");
      setDoc(res);
      setHits([]);
      setQuery("");
      setSelected([]);
      setCurrent(0);
      scrollRef.current?.scrollTo(0, 0);
      requestAnimationFrame(() => fitWidth(res));
    } catch (e) {
      setToastMsg(`Couldn't open ${name}: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(null);
    }
  }, [fitWidth]);

  const confirmDiscard = () => !doc?.canUndo || confirm("Discard your unsaved changes?");

  const openFile = async (file?: File) => {
    const f = file ?? (await pickFiles(OPENABLE))[0];
    if (!f || !confirmDiscard()) return;
    openBytes(await readFile(f), f.name);
  };

  // Save opens the name dialog; the chosen name is kept for later saves and exports.
  const save = useCallback(() => { if (doc) setSaveOpen(true); }, [doc]);

  const saveAs = async (name: string) => {
    setSaveOpen(false);
    setBusy("Saving");
    try {
      const info = await pdf.rename(name);
      setDoc(info);
      download(info.name, await pdf.save({}), "application/pdf");
      track("download");
    } catch (e) {
      setToastMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const rename = async (name: string) => {
    setRenameOpen(false);
    setDoc(await pdf.rename(name));
  };

  const print = async () => {
    const bytes = await pdf.save({});
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
    if (!window.open(url)) download(doc!.name, bytes, "application/pdf");
  };

  const undo = useCallback(() => run(() => pdf.undo()), [run]);
  const redo = useCallback(() => run(() => pdf.redo()), [run]);

  const goTo = useCallback((page: number, rect?: Rect) => {
    const el = scrollRef.current?.querySelector(`[data-page="${page}"]`) as HTMLElement | null;
    if (!el || !scrollRef.current) return;
    const offset = rect ? rect[1] * scale - 120 : -16;
    scrollRef.current.scrollTo({ top: el.offsetTop + offset, behavior: "smooth" });
    setCurrent(page);
  }, [scale]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    for (const p of el.querySelectorAll<HTMLElement>("[data-page]")) {
      if (p.offsetTop + p.offsetHeight > mid) { setCurrent(+p.dataset.page!); break; }
    }
  };

  const doSearch = async (q: string) => {
    setQuery(q);
    if (!q.trim()) { setHits([]); return; }
    const res = await pdf.search(q);
    setHits(res);
    setActiveHit(0);
    if (res.length) goTo(res[0].page, res[0].rects[0]);
    else setToastMsg(`No matches for "${q}".`);
  };
  const flatHits = useMemo(() => hits.flatMap((h) => h.rects.map((r) => ({ page: h.page, r }))), [hits]);
  const stepHit = (d: number) => {
    if (!flatHits.length) return;
    const i = (activeHit + d + flatHits.length) % flatHits.length;
    setActiveHit(i);
    goTo(flatHits[i].page, flatHits[i].r);
  };

  const chooseTool = useCallback(async (t: Tool) => {
    setTool(t);
    if (t === "signature") setSigOpen(true);
    if (t === "image") {
      const [f] = await pickFiles("image/png,image/jpeg,image/gif,image/webp,image/bmp");
      if (!f) return;
      const bytes = await readFile(f);
      const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
      setPending({ bytes, width: bmp.width, height: bmp.height, kind: "image" });
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const typing = (e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]");
      const k = e.key.toLowerCase();
      if (mod && k === "z" && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && k === "y" && !typing) { e.preventDefault(); redo(); return; }
      if (mod && k === "s") { e.preventDefault(); save(); return; }
      if (mod && k === "o") { e.preventDefault(); openFile(); return; }
      if (mod && k === "f" && doc) { e.preventDefault(); searchRef.current?.focus(); return; }
      if (mod && (k === "=" || k === "+")) { e.preventDefault(); setZoom((z) => Math.min(4, z * 1.2)); return; }
      if (mod && k === "-") { e.preventDefault(); setZoom((z) => Math.max(0.25, z / 1.2)); return; }
      if (typing || mod || !doc || toolsOpen || sigOpen || saveOpen || renameOpen) return;
      if (e.key === "Escape") { if (!isDraggingBlock()) setTool("select"); return; }
      const t = TOOLBAR.find((b) => b !== "sep" && b.key === k);
      if (t && t !== "sep") chooseTool(t.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    // Only warn when a change hasn't been saved to this browser yet (a reload would lose it).
    const warn = (e: BeforeUnloadEvent) => { if (savePending.current) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // Reopen the document that was open before a reload.
  useEffect(() => {
    loadSession().then((s) => { if (s && s.bytes?.length) openBytes(s.bytes, s.name, undefined, true); });
  }, [openBytes]);

  // Keep the open document saved in this browser, shortly after each change.
  useEffect(() => {
    if (!doc) return;
    if (doc.encrypted) { clearSession(); return; } // never store an unlocked copy of a protected file
    savePending.current = true;
    const t = setTimeout(async () => {
      try {
        const bytes = await pdf.sessionBytes();
        if (bytes) await saveSession({ name: doc.name, bytes, savedAt: Date.now() });
      } finally {
        savePending.current = false;
      }
    }, 500);
    return () => clearTimeout(t);
  }, [doc?.version, doc?.name, doc?.encrypted]); // eslint-disable-line react-hooks/exhaustive-deps

  const closeDoc = () => {
    if (!doc || !confirm("Close this document? Download it first if you want to keep your changes.")) return;
    clearSession();
    setDoc(null);
    setTool("editText");
  };

  const hitsByPage = useMemo(() => {
    const m = new Map<number, Rect[]>();
    hits.forEach((h) => m.set(h.page, h.rects));
    return m;
  }, [hits]);
  const activeFlat = flatHits[activeHit];
  const pendingUrl = useMemo(() => pending ? URL.createObjectURL(new Blob([pending.bytes as BlobPart])) : "", [pending]);

  const showOpts = ["addText", "ink", "rect", "ellipse", "line", "arrow", "underline", "strikeout", "highlight"].includes(tool);

  return (
    <div className="app"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.relatedTarget) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) openFile(f); }}
    >
      <header className="topbar">
        <button className="brand" onClick={closeDoc} disabled={!doc} title={doc ? "Close document and go to the home page" : undefined}><div className="brand-mark"><PenLine size={17} /></div><span>PDFriend</span></button>
        {doc && <button className="file-name" onClick={() => setRenameOpen(true)} title="Rename file">{doc.name}</button>}
        <button onClick={() => openFile()} title="Open (⌘O)"><FolderOpen size={16} /> <span className="lbl">Open</span></button>
        {doc && (
          <>
            <button className="primary" onClick={save} title="Download PDF (⌘S)"><Download size={16} /> <span className="lbl">Save</span></button>
            <span className="divider" />
            <button className="icon" onClick={undo} disabled={!doc.canUndo} title="Undo (⌘Z)"><Undo2 size={16} /></button>
            <button className="icon" onClick={redo} disabled={!doc.canRedo} title="Redo (⇧⌘Z)"><Redo2 size={16} /></button>
            <span className="divider" />
            <button className="icon" onClick={() => setZoom((z) => Math.max(0.25, z / 1.2))} title="Zoom out"><Minus size={16} /></button>
            <button className="zoom" onClick={() => fitWidth(doc)} title="Fit width">{Math.round(zoom * 100)}%</button>
            <button className="icon" onClick={() => setZoom((z) => Math.min(4, z * 1.2))} title="Zoom in"><Plus size={16} /></button>
            <span className="divider" />
            <div className="search">
              <Search size={15} />
              <input ref={searchRef} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { if (flatHits.length && query) stepHit(e.shiftKey ? -1 : 1); else doSearch(query); }
                  if (e.key === "Escape") doSearch("");
                }} />
              {flatHits.length > 0 && <span className="count">{activeHit + 1}/{flatHits.length}</span>}
              {query && <button className="icon" onClick={() => doSearch("")} aria-label="Clear search"><X size={14} /></button>}
            </div>
            <span className="spacer" />
            <span className="page-ind">Page {current + 1} / {doc.pages.length}</span>
            <button className="icon" onClick={print} title="Print"><Printer size={16} /></button>
            <button onClick={() => setToolsOpen(true)}><LayoutGrid size={16} /> <span className="lbl">All tools</span></button>
          </>
        )}
        {!doc && <span className="spacer" />}
        <button className="icon theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-label="Toggle dark mode">
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </header>

      {!doc ? (
        <Welcome onOpen={() => openFile()} onBlank={async () => setDoc(await pdf.newBlank())} onTool={(t) => setToolsOpen(t)} busy={!!busy} />
      ) : (
        <div className="editor">
          <div className="docs-toolbar" role="toolbar" aria-label="Editing tools">
            <button className={`tb ${pagesOpen ? "on" : ""}`} onClick={() => setPagesOpen(!pagesOpen)} title={pagesOpen ? "Hide pages" : "Show pages"} aria-label="Pages panel">
              <PanelLeft size={18} />
            </button>
            <span className="tb-sep" />
            {TOOLBAR.map((t, i) => t === "sep" ? <span key={i} className="tb-sep" /> : (
              <button key={t.id} className={`tb ${tool === t.id ? "on" : ""}`} onClick={() => chooseTool(t.id)}
                title={`${t.label}${t.key ? ` (${t.key.toUpperCase()})` : ""}`} aria-label={t.label} aria-pressed={tool === t.id}>
                <t.icon size={18} />
              </button>
            ))}
            {(showOpts || tool === "note" || tool === "space" || tool === "arrange" || ((tool === "image" || tool === "signature") && pending?.kind === tool)) && <span className="tb-sep" />}
            <div className="tb-opts">
              {showOpts && tool !== "note" && (
                <>
                  {tool === "highlight" ? (
                    <input type="color" value={opts.highlight} onChange={(e) => setOpts({ ...opts, highlight: e.target.value })} title="Highlight colour" />
                  ) : (
                    <input type="color" value={opts.color} onChange={(e) => setOpts({ ...opts, color: e.target.value })} title="Colour" />
                  )}
                  {["ink", "rect", "ellipse", "line", "arrow"].includes(tool) && (
                    <label title="Line width"><span className="lbl-sm">Width</span><input type="range" min={0.5} max={12} step={0.5} value={opts.width} onChange={(e) => setOpts({ ...opts, width: +e.target.value })} /></label>
                  )}
                  {(tool === "rect" || tool === "ellipse") && (
                    <label><input type="checkbox" checked={opts.fill} onChange={(e) => setOpts({ ...opts, fill: e.target.checked })} /> Fill</label>
                  )}
                  {tool === "addText" && (
                    <>
                      <select value={opts.font} onChange={(e) => setOpts({ ...opts, font: e.target.value as ToolOptions["font"] })} title="Font">
                        <option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option>
                      </select>
                      <input type="number" min={4} max={200} value={opts.size} onChange={(e) => setOpts({ ...opts, size: +e.target.value || 12 })} title="Size" />
                    </>
                  )}
                </>
              )}
              {tool === "note" && (
                <>
                  {NOTE_COLORS.map((c) => (
                    <button key={c.name} className={`swatch ${rgbToHex(c.rgb) === rgbToHex(opts.noteColor) ? "on" : ""}`} style={{ background: rgbToHex(c.rgb) }}
                      title={c.name} aria-label={`${c.name} note`} onClick={() => setOpts({ ...opts, noteColor: c.rgb })} />
                  ))}
                  <span className="seg">
                    <button className={opts.noteKind === "sticky" ? "on" : ""} onClick={() => setOpts({ ...opts, noteKind: "sticky" })}>Sticky</button>
                    <button className={opts.noteKind === "box" ? "on" : ""} onClick={() => setOpts({ ...opts, noteKind: "box" })}>Box</button>
                  </span>
                </>
              )}
              {tool === "space" && (
                <label title="How much space to add"><input type="number" min={0.25} max={9} step={0.25} value={opts.space / 72}
                  onChange={(e) => setOpts({ ...opts, space: Math.min(9, Math.max(0.25, +e.target.value || 0.25)) * 72 })} /> in</label>
              )}
              {(tool === "space" || tool === "arrange") && (
                <label title="When on, page numbers and footers stay at the bottom of each page while content moves. Turn off if a line near the bottom won't move.">
                  <input type="checkbox" checked={opts.keepFooters} onChange={(e) => setOpts({ ...opts, keepFooters: e.target.checked })} />
                  Keep page numbers
                </label>
              )}
              {(tool === "image" || tool === "signature") && pending?.kind === tool && (
                <>
                  <img className="pending-preview" src={pendingUrl} alt="" />
                  <button className="tb-text" onClick={() => (tool === "signature" ? setSigOpen(true) : chooseTool("image"))}>Change</button>
                </>
              )}
            </div>
          </div>
          <div className="workspace">
            {pagesOpen && (
              <Sidebar doc={doc} current={current} selected={selected} setSelected={setSelected} goTo={goTo} run={run} hits={hits}
                onExtract={async (pages) => {
                  setBusy("Extracting");
                  try { download(doc.name.replace(/\.pdf$/i, "") + "-pages.pdf", await pdf.extract([...pages].sort((a, b) => a - b)), "application/pdf"); }
                  finally { setBusy(null); }
                }} />
            )}
            <main className="main">
              <div className="scroller" ref={scrollRef} onScroll={onScroll}>
                {doc.pages.map((pg, i) => (
                  <PageView key={i} index={i} page={pg} scale={scale} tool={tool} opts={opts}
                    hits={hitsByPage.get(i) ?? []}
                    activeHit={activeFlat?.page === i ? flatHits.slice(0, activeHit).filter((h) => h.page === i).length : -1}
                    pendingImage={pending?.kind === tool ? pending : null} run={run}
                    onNeedImage={() => (tool === "signature" ? setSigOpen(true) : chooseTool("image"))}
                    onNoteStyle={(st) => setOpts((o) => ({ ...o, noteKind: st.kind, noteColor: st.color, noteSize: st.size }))} />
                ))}
              </div>
              {hintFor === tool && HINTS[tool] && (
                <div className="hint-pill" role="status">
                  {HINTS[tool]}
                  <button className="icon" onClick={() => setHintFor(null)} aria-label="Dismiss tip"><X size={14} /></button>
                </div>
              )}
            </main>
          </div>
        </div>
      )}

      {sigOpen && <SignaturePad onClose={() => setSigOpen(false)} onDone={(img) => { setPending(img); setSigOpen(false); setTool("signature"); }} />}
      {toolsOpen && (doc || toolsOpen !== true) && (
        <ToolsDialog doc={doc ?? EMPTY_DOC} initial={toolsOpen === true ? undefined : toolsOpen} onClose={() => setToolsOpen(null)}
          run={run} setBusy={setBusy} toast={setToastMsg} openNew={(b, n) => openBytes(b, n)} />
      )}
      {saveOpen && doc && <SaveDialog name={doc.name} onSave={saveAs} onCancel={() => setSaveOpen(false)} />}
      {renameOpen && doc && <SaveDialog name={doc.name} title="Rename file" action="Rename" onSave={rename} onCancel={() => setRenameOpen(false)} />}
      {pwPrompt && <PasswordPrompt name={pwPrompt.name} wrong={pwPrompt.wrong} onCancel={() => setPwPrompt(null)} onSubmit={(pw) => openBytes(pwPrompt.bytes, pwPrompt.name, pw)} />}
      {busy && <div className="busy"><div className="spinner" />{busy}…</div>}
      {toastMsg && <div className="toast" role="status" onClick={() => setToastMsg(null)}>{toastMsg}</div>}
      {dragOver && <div className="drop-overlay">Drop to open</div>}
    </div>
  );
}

function Welcome({ onOpen, onBlank, onTool, busy }: { onOpen: () => void; onBlank: () => void; onTool: (t: ToolId) => void; busy: boolean }) {
  return (
    <div className="welcome">
      <div className="home">
        <section className="hero">
          <div className="desk" onClick={onOpen} onKeyDown={(e) => e.key === "Enter" && onOpen()} role="button" tabIndex={0} aria-label="Open a file">
            <div className="sheet back" />
            <div className="sheet front">
              <span className="sheet-title">Drop a file<br />on the desk</span>
              <span className="sheet-sub">PDF, Word, Excel, PowerPoint, images and more</span>
              <span className="sheet-cta">or click to choose one <ArrowRight size={15} /></span>
            </div>
          </div>
          <div className="hero-text">
            <p className="kicker">free · private · no sign-up</p>
            <h1>Edit any PDF, <span className="scribble">comfortably</span>.</h1>
            <p className="lede">Edit, sign and convert PDFs right in your browser. Nothing gets uploaded.</p>
            <div className="hero-actions">
              <button className="primary big" onClick={onOpen}><FolderOpen size={18} /> {busy ? "Opening…" : "Open a file"}</button>
              <button className="text-link" onClick={onBlank}>Blank page</button>
              <button className="text-link" onClick={() => onTool("topdf")}>Files to PDF</button>
            </div>
          </div>
        </section>
        <section className="showcase">
          <div className="showcase-text">
            <h2>Retype what's already there</h2>
            <p>Click a line and retype it. No white boxes; the new text matches the original font.</p>
          </div>
          <EditDemo />
        </section>
        <section className="tools-section">
          <h2>Everything in one toolbox</h2>
          <Toolbox />
        </section>
        <footer className="home-foot">
          <span>Free and open source</span><span>Built on MuPDF</span><span>Your files never leave this tab</span>
        </footer>
      </div>
    </div>
  );
}
