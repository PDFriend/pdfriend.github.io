import { Check, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { NoteKind, NoteStyle, Point, RGB } from "../pdf/types";
import { rgbToHex } from "../tools";

export const NOTE_COLORS: { name: string; rgb: RGB }[] = [
  { name: "Yellow", rgb: [1, 0.89, 0.48] },
  { name: "Pink", rgb: [1, 0.78, 0.84] },
  { name: "Green", rgb: [0.79, 0.92, 0.71] },
  { name: "Blue", rgb: [0.75, 0.88, 0.96] },
  { name: "Brown", rgb: [0.55, 0.35, 0.17] },
];

interface Props {
  at: Point; // top-left, in PDF points
  width: number; // in points
  scale: number;
  initialText: string;
  initialStyle: NoteStyle;
  onCommit: (text: string, style: NoteStyle) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

/** A note you write on directly, on top of the page, before it's added to the PDF. */
export function NoteEditor(p: Props) {
  const [text, setText] = useState(p.initialText);
  const [style, setStyle] = useState<NoteStyle>(p.initialStyle);
  const rootRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [barShift, setBarShift] = useState(0);
  const latest = useRef({ text, style });
  latest.current = { text, style };

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, []);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
  }, [text, style, p.scale]);

  // Keep the note's toolbar inside the page when the note sits near the right edge.
  useLayoutEffect(() => {
    const bar = barRef.current, page = rootRef.current?.closest(".page");
    if (!bar || !page) return;
    const over = bar.getBoundingClientRect().right - barShift - (page.getBoundingClientRect().right - 6);
    const room = rootRef.current!.getBoundingClientRect().left - page.getBoundingClientRect().left - 6;
    setBarShift(over > 0 ? -Math.min(over, Math.max(0, room)) : 0);
  }, [p.at, p.width, p.scale, style.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clicking anywhere outside the note saves it (empty notes are just dropped).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      const { text: t, style: s } = latest.current;
      if (t.trim()) p.onCommit(t, s);
      else p.onCancel();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [p]);

  const commit = () => (text.trim() ? p.onCommit(text, style) : p.onCancel());
  const s = p.scale;
  const sticky = style.kind === "sticky";
  // A box note uses the colour for its border, so light paper colours are deepened.
  const boxColor: RGB = style.color.every((v) => v > 0.6) ? (style.color.map((v) => v * 0.62) as RGB) : style.color;

  return (
    <div ref={rootRef} className="note-editor" style={{ left: p.at[0] * s, top: p.at[1] * s, width: p.width * s }}
      onPointerDown={(e) => e.stopPropagation()}>
      <div className="note-bar" ref={barRef} style={{ transform: `translateX(${barShift}px)` }}>
        {NOTE_COLORS.map((c) => (
          <button key={c.name} className={`swatch ${rgbToHex(c.rgb) === rgbToHex(style.color) ? "on" : ""}`}
            style={{ background: rgbToHex(c.rgb) }} title={c.name} aria-label={c.name}
            onClick={() => setStyle({ ...style, color: c.rgb })} />
        ))}
        <span className="sep" />
        {(["sticky", "box"] as NoteKind[]).map((k) => (
          <button key={k} className={`chip ${style.kind === k ? "on" : ""}`} onClick={() => setStyle({ ...style, kind: k })}>
            {k === "sticky" ? "Sticky" : "Box"}
          </button>
        ))}
        <select value={style.size} onChange={(e) => setStyle({ ...style, size: +e.target.value })} title="Text size">
          {[9, 10, 11, 12, 14, 16, 18].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span className="sep" />
        {p.onDelete && <button className="icon" onClick={p.onDelete} title="Delete note"><Trash2 size={14} /></button>}
        <button className="primary small" onClick={commit} title="Done (⌘↵)"><Check size={14} /> Done</button>
        <button className="icon" onClick={p.onCancel} title="Cancel (Esc)"><X size={14} /></button>
      </div>
      <textarea
        ref={taRef}
        className={`note-paper ${style.kind}`}
        value={text}
        placeholder="Write your note…"
        spellCheck
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(); }
          if (e.key === "Escape") { e.preventDefault(); p.onCancel(); }
        }}
        style={{
          fontSize: style.size * s,
          padding: 9 * s,
          minHeight: (style.size * 2 + 18) * s,
          background: sticky ? rgbToHex(style.color) : "#fff",
          borderColor: sticky ? undefined : rgbToHex(boxColor),
        }}
      />
    </div>
  );
}

/** The colour a box note's border is drawn in (matches the editor). */
export function noteBorderColor(c: RGB): RGB {
  return c.every((v) => v > 0.6) ? (c.map((v) => v * 0.62) as RGB) : c;
}
