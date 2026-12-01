import { Bold, Check, Italic, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FontChoice, Point, TextStyle } from "../pdf/types";
import { cssFont, hexToRgb, rgbToHex } from "../tools";

interface Props {
  at: Point; // top-left in PDF points
  minWidth: number; // in points
  scale: number;
  initialText: string;
  initialStyle: TextStyle;
  allowOriginal: boolean;
  serif?: boolean;
  mono?: boolean;
  plain?: boolean; // sticky-note mode: no font controls
  onCommit: (text: string, style: TextStyle) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

/** Inline editor shown on top of the page for editing a line, adding text, or writing a note. */
export function TextEditor(p: Props) {
  const [text, setText] = useState(p.initialText);
  const [style, setStyle] = useState<TextStyle>(p.initialStyle);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
    el.style.width = "auto";
    el.style.width = Math.max(p.minWidth * p.scale, el.scrollWidth + 8) + "px";
  }, [text, style, p.scale, p.minWidth]);

  const set = <K extends keyof TextStyle>(k: K, v: TextStyle[K]) => setStyle((s) => ({ ...s, [k]: v }));
  const commit = () => p.onCommit(text, style);

  return (
    <div className="text-editor" style={{ left: p.at[0] * p.scale, top: p.at[1] * p.scale }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="te-bar">
        {!p.plain && (
          <>
            <select value={style.font} onChange={(e) => set("font", e.target.value as FontChoice)} title="Font">
              {p.allowOriginal && <option value="original">Original font</option>}
              <option value="sans">Sans (Helvetica)</option>
              <option value="serif">Serif (Times)</option>
              <option value="mono">Mono (Courier)</option>
            </select>
            <input type="number" min={4} max={200} step={0.5} value={+style.size.toFixed(1)} title="Size"
              onChange={(e) => set("size", Math.max(1, +e.target.value || 1))} />
            <input type="color" value={rgbToHex(style.color)} onChange={(e) => set("color", hexToRgb(e.target.value))} title="Colour" />
            <button className={style.bold ? "on" : ""} onClick={() => set("bold", !style.bold)} title="Bold"><Bold size={14} /></button>
            <button className={style.italic ? "on" : ""} onClick={() => set("italic", !style.italic)} title="Italic"><Italic size={14} /></button>
          </>
        )}
        {p.onDelete && <button onClick={p.onDelete} title="Delete this line"><Trash2 size={14} /></button>}
        <button className="primary" onClick={commit} title="Apply (Enter)"><Check size={14} /></button>
        <button onClick={p.onCancel} title="Cancel (Esc)"><X size={14} /></button>
      </div>
      <textarea
        ref={ref}
        value={text}
        rows={1}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
          if (e.key === "Escape") { e.preventDefault(); p.onCancel(); }
        }}
        style={p.plain ? undefined : {
          fontFamily: cssFont(style.font, p.serif, p.mono),
          fontSize: style.size * p.scale,
          lineHeight: 1.2,
          color: rgbToHex(style.color),
          fontWeight: style.bold ? 700 : 400,
          fontStyle: style.italic ? "italic" : "normal",
        }}
        placeholder={p.plain ? "Write a note…" : "Type here"}
      />
    </div>
  );
}
