import { GripVertical } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { pdf } from "../pdf/client";

interface Block { top: number; bottom: number }
interface Placed extends Block { to: number }

const PAD = 3; // points of breathing room drawn around each block

/**
 * Work out where every block ends up when block `i` is dropped at `to`.
 * Other blocks stay put unless they'd overlap; then they're pushed down just enough,
 * keeping their original spacing to each other. Dropping above another block reorders them.
 */
function resolve(blocks: Block[], i: number, to: number): Placed[] {
  const pos = blocks.map((b, k) => ({ ...b, to: k === i ? to : b.top, k }));
  const order = [...pos].sort((a, b) => a.to - b.to || (a.k === i ? -1 : b.k === i ? 1 : a.k - b.k));
  let prev: (typeof pos)[number] | null = null;
  for (const p of order) {
    if (prev) {
      // Neighbours keep the spacing they had; blocks meeting in a new order get a small gap.
      const minGap = prev.k === p.k - 1 ? Math.max(4, p.top - prev.bottom) : 10;
      p.to = Math.max(p.to, prev.to + (prev.bottom - prev.top) + minGap);
    }
    prev = p;
  }
  return pos.map(({ top, bottom, to }) => ({ top, bottom, to }));
}

const inches = (pt: number) => `${(Math.round((pt / 72) * 20) / 20).toFixed(2).replace(/\.?0+$/, "")} in`;

interface Props {
  index: number;
  scale: number;
  version: number;
  canvas: React.RefObject<HTMLCanvasElement | null>;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
}

/** Drag questions and paragraphs up and down a page, with exact spacing shown while dragging. */
export function BlockArranger({ index, scale, version, canvas, run }: Props) {
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [limit, setLimit] = useState(0);
  const [layout, setLayout] = useState<Placed[] | null>(null);
  const [dragI, setDragI] = useState<number | null>(null);
  const [imgs, setImgs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    pdf.pageBlocks(index)
      .then((r) => { if (!cancelled) { setBlocks(r.blocks); setLimit(r.limit); setError(null); } })
      .catch((e) => { if (!cancelled) { setBlocks([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { cancelled = true; };
  }, [index, version]);

  useEffect(() => () => cleanup.current?.(), []);

  // Picture of each block, cut from the rendered page, used as the drag preview.
  const snapshot = () => {
    const c = canvas.current;
    if (!c) return [];
    const ratio = c.width / c.clientWidth;
    return blocks.map((b) => {
      const sy = Math.max(0, (b.top - PAD) * scale * ratio);
      const sh = Math.max(1, (b.bottom - b.top + PAD * 2) * scale * ratio);
      const out = document.createElement("canvas");
      out.width = c.width;
      out.height = Math.round(sh);
      out.getContext("2d")!.drawImage(c, 0, sy, c.width, sh, 0, 0, c.width, sh);
      return out.toDataURL();
    });
  };

  const commit = (placed: Placed[]) => {
    if (placed.some((m) => Math.abs(m.to - m.top) > 0.5)) run(() => pdf.arrangeBlocks(index, placed), "Moving");
  };

  const startDrag = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    let current: Placed[] = blocks.map((b) => ({ ...b, to: b.top }));
    setImgs(snapshot());
    setLayout(current);
    setDragI(i);
    const move = (ev: PointerEvent) => {
      const to = Math.max(PAD, blocks[i].top + (ev.clientY - startY) / scale);
      current = resolve(blocks, i, to);
      setLayout(current);
    };
    const up = () => {
      cleanup.current?.();
      setDragI(null);
      setLayout(null);
      setImgs([]);
      commit(current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    cleanup.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      cleanup.current = null;
    };
  };

  // Arrow keys nudge a block by 1/4 inch (Shift: 1 inch).
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const step = (e.shiftKey ? 72 : 18) * (e.key === "ArrowUp" ? -1 : 1);
    commit(resolve(blocks, i, Math.max(PAD, blocks[i].top + step)));
  };

  const s = scale;
  const y = (pt: number) => pt * s;

  if (error) return <div className="arrange-note">{error}</div>;

  // Gap above the dragged block, measured to whatever now sits above it.
  let gapLabel: { top: number; text: string } | null = null;
  if (layout && dragI !== null) {
    const me = layout[dragI];
    const above = layout.filter((m, k) => k !== dragI && m.to < me.to).sort((a, b) => b.to - a.to)[0];
    const gap = above ? me.to - (above.to + above.bottom - above.top) : me.to;
    const off = me.to + (me.bottom - me.top) > limit;
    gapLabel = { top: me.to, text: off ? "moves to the next page" : `${inches(Math.max(0, gap))} above` };
  }

  return (
    <div className="arranger">
      {!layout && blocks.map((b, i) => (
        <div key={i} className="block-box" style={{ top: y(b.top - PAD), height: y(b.bottom - b.top + PAD * 2) }}
          onPointerDown={(e) => startDrag(e, i)} onKeyDown={(e) => onKey(e, i)}
          tabIndex={0} role="button" aria-label={`Move block ${i + 1} (arrow keys nudge it)`}>
          <span className="block-grip"><GripVertical size={14} /></span>
        </div>
      ))}

      {layout && (
        <>
          <div className="block-limit" style={{ top: y(limit) }}><span>page ends here</span></div>
          {layout.map((m, i) => (m.to !== m.top || i === dragI) && (
            <div key={`c${i}`} className="block-cover" style={{ top: y(m.top - PAD), height: y(m.bottom - m.top + PAD * 2) }} />
          ))}
          {layout.map((m, i) => (m.to !== m.top || i === dragI) && imgs[i] && (
            <img key={`i${i}`} src={imgs[i]} alt="" draggable={false}
              className={`block-img ${i === dragI ? "dragging" : ""} ${m.to + (m.bottom - m.top) > limit ? "overflow" : ""}`}
              style={{ top: y(m.to - PAD), height: y(m.bottom - m.top + PAD * 2) }} />
          ))}
          {gapLabel && <div className="block-gap" style={{ top: y(gapLabel.top) }}>{gapLabel.text}</div>}
        </>
      )}
    </div>
  );
}
