import { Pencil, Trash2 } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { track } from "../lib/analytics";
import { pdf } from "../pdf/client";
import type { AnnotInfo, NoteStyle, PageInfo, Point, Rect, TextLine, TextStyle, WidgetInfo } from "../pdf/types";
import { DRAG_TOOLS, hexToRgb, type Tool, type ToolOptions } from "../tools";
import { BlockArranger } from "./BlockArranger";
import { NoteEditor } from "./NoteEditor";
import { TextEditor } from "./TextEditor";

export interface PendingImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  kind: "image" | "signature";
}

interface Props {
  index: number;
  page: PageInfo;
  scale: number;
  tool: Tool;
  opts: ToolOptions;
  hits: Rect[];
  activeHit: number;
  pendingImage: PendingImage | null;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
  onNeedImage: () => void;
  onNoteStyle: (s: NoteStyle) => void;
}

type Editing =
  | { kind: "line"; line: TextLine }
  | { kind: "new"; at: Point }
  | { kind: "note"; at: Point; width: number; existing?: { index: number; text: string; style: NoteStyle } };

function spaceLabel(pt: number) {
  const inches = pt / 72;
  return Number.isInteger(inches) ? `${inches} in` : `${inches.toFixed(1)} in`;
}

function norm(a: Point, b: Point): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

export const PageView = memo(function PageView(p: Props) {
  const { index, page, scale, tool } = p;
  const rev = page.rev; // only redraw when this page itself changed
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [lines, setLines] = useState<TextLine[]>([]);
  const [annots, setAnnots] = useState<AnnotInfo[]>([]);
  const [widgets, setWidgets] = useState<WidgetInfo[]>([]);
  // Gesture state lives in refs so a quick click (down + up before a re-render) still works;
  // the state copies only drive the on-screen preview.
  const [drag, setDragState] = useState<{ a: Point; b: Point } | null>(null);
  const [ink, setInkState] = useState<Point[] | null>(null);
  const dragRef = useRef<{ a: Point; b: Point } | null>(null);
  const inkRef = useRef<Point[] | null>(null);
  const setDrag = (v: { a: Point; b: Point } | null) => { dragRef.current = v; setDragState(v); };
  const setInk = (v: Point[] | null) => { inkRef.current = v; setInkState(v); };
  const [editing, setEditing] = useState<Editing | null>(null);
  const [selAnnot, setSelAnnot] = useState<number | null>(null);
  const [cuts, setCuts] = useState<{ y: number; major: boolean }[]>([]);
  const [spaceAt, setSpaceAt] = useState<number | null>(null);
  // Moving a sticky note with the Select tool.
  const [noteDrag, setNoteDrag] = useState<{ index: number; dx: number; dy: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Render the page bitmap.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      try {
        const r = await pdf.render(index, scale * dpr);
        const c = canvasRef.current;
        if (cancelled || !c) return;
        c.width = r.width;
        c.height = r.height;
        c.getContext("2d")!.putImageData(new ImageData(r.pixels as ImageDataArray, r.width, r.height), 0, 0);
        window.dispatchEvent(new CustomEvent("pdfriend:rendered", { detail: { index, rev } }));
      } catch {
        /* page may have been deleted meanwhile */
      }
    }, 40);
    return () => { cancelled = true; clearTimeout(t); };
  }, [visible, index, scale, rev]);

  // Load whatever the current tool needs to show on top of the page.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    if (tool === "editText") pdf.getTextLines(index).then((l) => !cancelled && setLines(l)).catch(() => {});
    if (tool === "select") pdf.listAnnots(index).then((a) => !cancelled && setAnnots(a)).catch(() => {});
    if (tool === "forms") pdf.listWidgets(index).then((w) => !cancelled && setWidgets(w)).catch(() => {});
    if (tool === "space") pdf.spaceCuts(index).then((c) => !cancelled && setCuts(c)).catch(() => {});
    return () => { cancelled = true; };
  }, [visible, index, rev, tool, p.opts.keepFooters]);

  useEffect(() => { setEditing(null); setSelAnnot(null); }, [tool, rev]);

  const toPt = useCallback((e: React.PointerEvent | PointerEvent): Point => {
    const r = wrapRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale];
  }, [scale]);

  const textStyle = (): TextStyle => ({
    font: p.opts.font, size: p.opts.size, color: hexToRgb(p.opts.color), bold: p.opts.bold, italic: p.opts.italic,
  });

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || editing) return;
    const pt = toPt(e);
    if (DRAG_TOOLS.includes(tool)) {
      if ((tool === "image" || tool === "signature") && !p.pendingImage) return p.onNeedImage();
      try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }
      setDrag({ a: pt, b: pt });
    } else if (tool === "ink") {
      try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }
      setInk([pt]);
    } else if (tool === "addText") {
      setEditing({ kind: "new", at: pt });
    } else if (tool === "select") {
      setSelAnnot(null);
    } else if (tool === "space") {
      const y = nearestCut(pt[1], e.shiftKey);
      setSpaceAt(null);
      if (y !== null) p.run(() => pdf.insertSpace(index, y, p.opts.space), "Adding space");
    }
  };

  // Snap to the nearest gap between paragraphs/questions (any line gap while Shift is held),
  // so space never splits a line of text.
  const nearestCut = (y: number, anyLine: boolean) => {
    const pool = anyLine ? cuts : cuts.filter((c) => c.major);
    const list = pool.length ? pool : cuts;
    if (!list.length) return null;
    return list.reduce((best, c) => (Math.abs(c.y - y) < Math.abs(best.y - y) ? c : best), list[0]).y;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current, k = inkRef.current;
    if (d) setDrag({ a: d.a, b: toPt(e) });
    else if (k) setInk([...k, toPt(e)]);
    else if (tool === "space") setSpaceAt(nearestCut(toPt(e)[1], e.shiftKey));
  };

  const onPointerUp = () => {
    const color = hexToRgb(p.opts.color);
    const ink = inkRef.current, drag = dragRef.current;
    if (ink) {
      const stroke = ink;
      setInk(null);
      if (stroke.length > 1) p.run(() => pdf.addAnnot(index, { kind: "ink", strokes: [stroke], color, width: p.opts.width }));
      return;
    }
    if (!drag) return;
    const { a, b } = drag;
    setDrag(null);
    const r = norm(a, b);
    const tiny = r[2] - r[0] < 3 && r[3] - r[1] < 3;
    switch (tool) {
      case "highlight": case "underline": case "strikeout":
        if (!tiny) p.run(() => pdf.addAnnot(index, { kind: tool, p: a, q: b, color: tool === "highlight" ? hexToRgb(p.opts.highlight) : color }));
        break;
      case "rect": case "ellipse":
        if (!tiny) p.run(() => pdf.addAnnot(index, { kind: tool, rect: r, color, width: p.opts.width, fill: p.opts.fill ? color : null }));
        break;
      case "line": case "arrow":
        if (!tiny) p.run(() => pdf.addAnnot(index, { kind: tool, a, b, color, width: p.opts.width }));
        break;
      case "whiteout":
        if (!tiny) p.run(() => pdf.whiteout(index, r));
        break;
      case "redact":
        if (!tiny) p.run(() => pdf.redact(index, r), "Redacting");
        break;
      case "note": {
        // Click for a standard-width note, or drag across to choose its width.
        const width = Math.min(page.width - 16, tiny ? 180 : Math.max(80, r[2] - r[0]));
        const start: Point = tiny ? a : [r[0], r[1]];
        setEditing({ kind: "note", at: clampNote(start, width, 40), width });
        break;
      }
      case "image": case "signature": {
        const img = p.pendingImage!;
        const aspect = img.height / img.width;
        let rect: Rect;
        if (tiny) {
          const w = img.kind === "signature" ? 160 : Math.min(img.width * 0.75, 300);
          rect = [a[0], a[1], a[0] + w, a[1] + w * aspect];
        } else {
          let w = r[2] - r[0], h = w * aspect;
          if (h > r[3] - r[1]) { h = r[3] - r[1]; w = h / aspect; }
          rect = [r[0], r[1], r[0] + w, r[1] + h];
        }
        p.run(() => pdf.insertImage(index, rect, img.bytes));
        break;
      }
    }
  };

  const commitEdit = (text: string, style: TextStyle) => {
    const ed = editing;
    setEditing(null);
    if (!ed) return;
    if (ed.kind === "line") {
      const l = ed.line;
      const same = text === l.text && style.font === "original" && style.size === l.size && style.bold === l.bold &&
        style.italic === l.italic && style.color.every((v, i) => Math.abs(v - l.color[i]) < 0.01);
      if (!same) { track("edit-text"); p.run(() => pdf.editLine(index, l.id, text, style)); }
    } else if (ed.kind === "new") {
      if (text.trim()) p.run(() => pdf.addText(index, ed.at, text, style));
    }
  };

  // Keep a note (top-left `at`, given size in points) inside the page.
  const clampNote = (at: Point, w: number, h: number): Point => [
    Math.min(Math.max(4, at[0]), Math.max(4, page.width - w - 8)),
    Math.min(Math.max(4, at[1]), Math.max(4, page.height - h - 8)),
  ];

  const noteStyle = (): NoteStyle => ({ kind: p.opts.noteKind, color: p.opts.noteColor, size: p.opts.noteSize });
  const commitNote = (text: string, style: NoteStyle) => {
    const ed = editing;
    setEditing(null);
    if (ed?.kind !== "note") return;
    p.onNoteStyle(style); // the next note starts with the same look
    if (ed.existing) p.run(() => pdf.updateNote(index, ed.existing!.index, text, style));
    else { track("note"); p.run(() => pdf.addNote(index, ed.at, ed.width, text, style)); }
  };
  const editNote = (a: AnnotInfo) => {
    if (!a.note) return;
    const shadow = a.note.kind === "sticky" ? 3 : 0;
    setSelAnnot(null);
    setEditing({ kind: "note", at: [a.rect[0], a.rect[1]], width: a.rect[2] - a.rect[0] - shadow, existing: { index: a.index, text: a.contents, style: a.note } });
  };

  // Drag a sticky note to move it (Select tool).
  const startNoteDrag = (e: React.PointerEvent, a: AnnotInfo) => {
    const start = toPt(e);
    let dx = 0, dy = 0;
    const move = (ev: PointerEvent) => {
      const q = toPt(ev);
      dx = q[0] - start[0]; dy = q[1] - start[1];
      setNoteDrag({ index: a.index, dx, dy });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setNoteDrag(null);
      if (Math.hypot(dx, dy) > 2 && a.note) {
        const to = clampNote([a.rect[0] + dx, a.rect[1] + dy], a.rect[2] - a.rect[0], a.rect[3] - a.rect[1]);
        p.run(() => pdf.updateNote(index, a.index, a.contents, a.note!, to));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const s = scale;
  const box = (r: Rect) => ({ left: r[0] * s, top: r[1] * s, width: (r[2] - r[0]) * s, height: (r[3] - r[1]) * s });

  return (
    <div className="page-wrap" data-page={index}>
      <div
        ref={wrapRef}
        className={`page tool-${tool}`}
        style={{ width: page.width * s, height: page.height * s }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setSpaceAt(null)}
      >
        <canvas ref={canvasRef} style={{ width: "100%", height: "100%" }} />

        {tool === "arrange" && visible && (
          <BlockArranger index={index} scale={s} rev={rev} canvas={canvasRef} run={p.run} keepFooters={p.opts.keepFooters} />
        )}

        {tool === "space" && spaceAt !== null && (
          <div className="space-guide" style={{ top: spaceAt * s, height: Math.min(p.opts.space, page.height - spaceAt) * s }}>
            <span>+ {spaceLabel(p.opts.space)} of space here</span>
          </div>
        )}

        {p.hits.map((r, i) => (
          <div key={i} className={`hit ${i === p.activeHit ? "active" : ""}`} style={box(r)} />
        ))}

        {tool === "editText" && lines.map((l) => (
          editing?.kind === "line" && editing.line.id === l.id ? null : (
            <div key={l.id} className="line-box" style={box(l.bbox)} title={`${l.fontName} · ${l.size.toFixed(1)}pt — click to edit`}
              onPointerDown={(e) => { e.stopPropagation(); setEditing({ kind: "line", line: l }); }} />
          )
        ))}

        {tool === "select" && annots.map((a) => {
          const moving = noteDrag?.index === a.index;
          const r: Rect = moving ? [a.rect[0] + noteDrag!.dx, a.rect[1] + noteDrag!.dy, a.rect[2] + noteDrag!.dx, a.rect[3] + noteDrag!.dy] : a.rect;
          return (
            <div key={a.index} className={`annot-box ${selAnnot === a.index ? "sel" : ""} ${a.note ? "is-note" : ""} ${moving ? "moving" : ""}`} style={box(r)}
              title={a.note ? "Drag to move · double-click to edit" : a.contents || a.type}
              onPointerDown={(e) => { e.stopPropagation(); setSelAnnot(a.index); if (a.note) startNoteDrag(e, a); }}
              onDoubleClick={() => editNote(a)}>
              {selAnnot === a.index && !moving && (
                <div className="annot-actions" onPointerDown={(e) => e.stopPropagation()}>
                  {a.note && <button onClick={() => editNote(a)}><Pencil size={13} /> Edit</button>}
                  <button className="danger" onClick={() => p.run(() => pdf.deleteAnnot(index, a.index))}>
                    <Trash2 size={13} /> {a.note ? "Delete note" : `Delete ${a.type.toLowerCase()}`}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {tool === "forms" && widgets.map((w) => (
          <FormField key={w.index} w={w} style={box(w.rect)} scale={s}
            onSet={(v) => p.run(() => pdf.setWidget(index, w.index, v))} />
        ))}

        {drag && (tool === "line" || tool === "arrow" ? (
          <svg className="overlay-svg"><line x1={drag.a[0] * s} y1={drag.a[1] * s} x2={drag.b[0] * s} y2={drag.b[1] * s} stroke={p.opts.color} strokeWidth={p.opts.width * s} /></svg>
        ) : (
          <div className={`rubber rubber-${tool}`} style={{
            ...box(norm(drag.a, drag.b)),
            borderRadius: tool === "ellipse" ? "50%" : undefined,
            borderColor: tool === "rect" || tool === "ellipse" ? p.opts.color : undefined,
          }} />
        ))}

        {ink && (
          <svg className="overlay-svg">
            <polyline points={ink.map((q) => `${q[0] * s},${q[1] * s}`).join(" ")} fill="none" stroke={p.opts.color}
              strokeWidth={p.opts.width * s} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}

        {editing?.kind === "line" && (
          <TextEditor
            at={[editing.line.bbox[0], editing.line.bbox[1]]}
            minWidth={editing.line.bbox[2] - editing.line.bbox[0]}
            scale={s}
            initialText={editing.line.text}
            initialStyle={{ font: "original", size: editing.line.size, color: editing.line.color, bold: editing.line.bold, italic: editing.line.italic }}
            allowOriginal serif={editing.line.serif} mono={editing.line.mono}
            onCommit={commitEdit}
            onCancel={() => setEditing(null)}
            onDelete={() => commitEdit("", { font: "original", size: editing.line.size, color: editing.line.color, bold: false, italic: false })}
          />
        )}
        {editing?.kind === "new" && (
          <TextEditor at={editing.at} minWidth={120} scale={s} initialText="" initialStyle={textStyle()} allowOriginal={false}
            onCommit={commitEdit} onCancel={() => setEditing(null)} />
        )}
        {editing?.kind === "note" && (
          <NoteEditor at={editing.at} width={editing.width} scale={s}
            initialText={editing.existing?.text ?? ""} initialStyle={editing.existing?.style ?? noteStyle()}
            onCommit={commitNote} onCancel={() => setEditing(null)}
            onDelete={editing.existing ? () => { const i = editing.existing!.index; setEditing(null); p.run(() => pdf.deleteAnnot(index, i)); } : undefined} />
        )}
      </div>
      <div className="page-num">{index + 1}</div>
    </div>
  );
});

function FormField({ w, style, scale, onSet }: { w: WidgetInfo; style: React.CSSProperties; scale: number; onSet: (v: string | boolean) => void }) {
  const [val, setVal] = useState(w.value);
  useEffect(() => setVal(w.value), [w.value]);
  const fontSize = Math.max(9, Math.min(14 * scale, ((style.height as number) || 20) * 0.7));
  const common = { className: "form-field", style: { ...style, fontSize }, disabled: w.readOnly, title: w.name,
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation() };
  if (w.kind === "text") {
    const props = { ...common, value: val, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setVal(e.target.value),
      onBlur: () => val !== w.value && onSet(val) };
    return w.multiline ? <textarea {...props} /> : <input {...props} />;
  }
  if (w.kind === "checkbox" || w.kind === "radio") {
    const checked = !!w.value && w.value !== "Off";
    return <label {...common} className="form-field form-check"><input type="checkbox" checked={checked} disabled={w.readOnly} onChange={() => onSet(!checked)} /></label>;
  }
  if (w.kind === "combo" || w.kind === "list") {
    return (
      <select {...common} value={w.value} onChange={(e) => onSet(e.target.value)}>
        {!w.options.includes(w.value) && <option value={w.value}>{w.value}</option>}
        {w.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  return <div {...common} className="form-field form-other">{w.kind}</div>;
}
