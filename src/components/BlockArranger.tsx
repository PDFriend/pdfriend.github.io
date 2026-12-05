import { GripVertical } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { pdf } from "../pdf/client";

interface Block { top: number; bottom: number }
interface Placed extends Block { to: number }

const PAD = 3; // points of breathing room drawn around each block

/**
 * Where everything on a page ends up when `incoming` is dropped there at `to`.
 * `skip` is the index of the dragged block when it came from this same page.
 * Other blocks stay put unless they'd overlap; then they're pushed down just enough,
 * keeping their original spacing to each other. Dropping above another block reorders them.
 */
function resolve(blocks: Block[], incoming: Block, to: number, skip: number | null) {
  const items = blocks
    .map((b, k) => ({ ...b, to: b.top, k }))
    .filter((b) => b.k !== skip);
  const drag = { ...incoming, to, k: -1 };
  const order = [...items, drag].sort((a, b) => a.to - b.to || (a.k === -1 ? -1 : b.k === -1 ? 1 : a.k - b.k));
  let prev: (typeof order)[number] | null = null;
  for (const p of order) {
    if (prev) {
      // Neighbours keep the spacing they had; blocks meeting in a new order get a small gap.
      const minGap = prev.k >= 0 && p.k >= 0 && prev.k === p.k - 1 ? Math.max(4, p.top - prev.bottom) : 10;
      p.to = Math.max(p.to, prev.to + (prev.bottom - prev.top) + minGap);
    }
    prev = p;
  }
  return { own: blocks.map((b, k) => (k === skip ? null : { ...b, to: items.find((x) => x.k === k)!.to })), to: drag.to };
}

// ---- drag state shared by every page, so a block can be carried from one page to another

interface PageInfo { blocks: Block[]; limit: number; el: HTMLElement | null; snapshot: () => string[] }
const pages = new Map<number, PageInfo>();

interface Drag {
  src: number;
  i: number;
  block: Block;
  img: string;
  target: number;
  to: number; // new top of the dragged block on the target page
  own: (Placed | null)[]; // target page's own blocks after making room
}
let drag: Drag | null = null;
const listeners = new Set<() => void>();
const setDrag = (d: Drag | null) => { drag = d; listeners.forEach((l) => l()); };
function useDrag() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { listeners.add(force); return () => { listeners.delete(force); }; }, []);
  return drag;
}

const inches = (pt: number) => `${(Math.round((pt / 72) * 20) / 20).toFixed(2).replace(/\.?0+$/, "")} in`;

interface Props {
  index: number;
  scale: number;
  version: number;
  canvas: React.RefObject<HTMLCanvasElement | null>;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
}

/** Drag questions and paragraphs up and down a page, or onto the previous or next page. */
export function BlockArranger({ index, scale, version, canvas, run }: Props) {
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [limit, setLimit] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [imgs, setImgs] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const d = useDrag();

  useEffect(() => {
    let cancelled = false;
    pdf.pageBlocks(index)
      .then((r) => { if (!cancelled) { setBlocks(r.blocks); setLimit(r.limit); setError(null); setImgs([]); } })
      .catch((e) => { if (!cancelled) { setBlocks([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { cancelled = true; };
  }, [index, version]);

  // Picture of each block, cut from the rendered page, used as the drag preview.
  const snapshot = () => {
    const c = canvas.current;
    if (!c || !c.clientWidth) return [];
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

  // Register this page so a drag that started elsewhere can land here.
  useEffect(() => {
    const el = rootRef.current;
    pages.set(index, { blocks, limit, el, snapshot });
    return () => { if (pages.get(index)?.el === el) pages.delete(index); };
  });

  // When a drag arrives here, take pictures of this page's blocks so they can be shown moving.
  const involved = d && (d.target === index || d.src === index);
  useEffect(() => {
    if (involved && imgs.length === 0 && blocks.length) setImgs(snapshot());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [involved, blocks]);

  const startDrag = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const pics = imgs.length ? imgs : snapshot();
    setImgs(pics);
    const block = blocks[i];
    const grab = (e.clientY - rootRef.current!.getBoundingClientRect().top) / scale - block.top;
    let lastX = e.clientX, lastY = e.clientY;
    let current: Drag = { src: index, i, block, img: pics[i], target: index, to: block.top, own: blocks.map((b) => ({ ...b, to: b.top })) };
    current.own[i] = null;
    setDrag(current);

    const update = () => {
      // Which page is under the pointer? Between pages, keep the last one.
      const hit = (document.elementFromPoint(lastX, lastY) as HTMLElement | null)?.closest("[data-page]") as HTMLElement | null;
      const t = hit ? Number(hit.dataset.page) : current.target;
      const info = pages.get(t);
      if (!info?.el) return;
      const top = (lastY - info.el.getBoundingClientRect().top) / scale - grab;
      const r = resolve(info.blocks, block, Math.max(PAD, top), t === index ? i : null);
      current = { ...current, target: t, to: r.to, own: r.own };
      setDrag(current);
    };

    // Scroll the document when dragging near the top or bottom edge.
    const scroller = rootRef.current!.closest(".scroller") as HTMLElement | null;
    let raf = 0;
    const tick = () => {
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 70;
        const v = lastY < r.top + edge ? -Math.ceil((r.top + edge - lastY) / 4) : lastY > r.bottom - edge ? Math.ceil((lastY - (r.bottom - edge)) / 4) : 0;
        if (v) { scroller.scrollTop += v; update(); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const move = (ev: PointerEvent) => { lastX = ev.clientX; lastY = ev.clientY; update(); };
    const finish = (commit: boolean) => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
      const c = current;
      setDrag(null);
      if (!commit) return;
      if (c.target === c.src) {
        const placed = c.own.map((m, k) => m ?? { ...blocks[k], to: c.to });
        if (placed.some((m) => Math.abs(m.to - m.top) > 0.5)) run(() => pdf.arrangeBlocks(c.src, placed), "Moving");
      } else {
        const dstMoves = c.own.filter((m): m is Placed => m !== null);
        run(() => pdf.moveBlock(c.src, c.block, c.target, dstMoves, c.to), "Moving to page " + (c.target + 1));
      }
    };
    const up = () => finish(true);
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") finish(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
  };

  // Arrow keys nudge a block by 1/4 inch (Shift: 1 inch) within its page.
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const step = (e.shiftKey ? 72 : 18) * (e.key === "ArrowUp" ? -1 : 1);
    const r = resolve(blocks, blocks[i], Math.max(PAD, blocks[i].top + step), i);
    const placed = r.own.map((m, k) => m ?? { ...blocks[k], to: r.to });
    run(() => pdf.arrangeBlocks(index, placed), "Moving");
  };

  const y = (pt: number) => pt * scale;
  if (error) return <div className="arrange-note">{error}</div>;

  const isTarget = d?.target === index;
  const isSource = d?.src === index;

  // Gap above the dragged block, measured to whatever now sits above it.
  let gapLabel: string | null = null;
  if (d && isTarget) {
    const above = d.own.filter((m): m is Placed => !!m && m.to < d.to).sort((a, b) => b.to - a.to)[0];
    const gap = above ? d.to - (above.to + above.bottom - above.top) : d.to;
    gapLabel = d.to + (d.block.bottom - d.block.top) > limit ? "moves to the next page"
      : `${inches(Math.max(0, gap))} above${d.src !== index ? ` · page ${index + 1}` : ""}`;
  }

  return (
    <div className="arranger" ref={rootRef}>
      {!d && blocks.map((b, i) => (
        <div key={i} className="block-box" style={{ top: y(b.top - PAD), height: y(b.bottom - b.top + PAD * 2) }}
          onPointerDown={(e) => startDrag(e, i)} onKeyDown={(e) => onKey(e, i)}
          tabIndex={0} role="button" aria-label={`Move block ${i + 1} (arrow keys nudge it)`}>
          <span className="block-grip"><GripVertical size={14} /></span>
        </div>
      ))}

      {d && (isTarget || isSource) && (
        <>
          {isTarget && <div className="block-limit" style={{ top: y(limit) }}><span>page ends here</span></div>}
          {/* the dragged block leaves its old spot */}
          {isSource && (
            <div className="block-cover" style={{ top: y(d.block.top - PAD), height: y(d.block.bottom - d.block.top + PAD * 2) }} />
          )}
          {/* this page's blocks that had to move to make room */}
          {isTarget && d.own.map((m, k) => m && m.to !== m.top && imgs[k] && (
            <div key={`c${k}`} className="block-cover" style={{ top: y(m.top - PAD), height: y(m.bottom - m.top + PAD * 2) }} />
          ))}
          {isTarget && d.own.map((m, k) => m && m.to !== m.top && imgs[k] && (
            <img key={`i${k}`} src={imgs[k]} alt="" draggable={false}
              className={`block-img ${m.to + (m.bottom - m.top) > limit ? "overflow" : ""}`}
              style={{ top: y(m.to - PAD), height: y(m.bottom - m.top + PAD * 2) }} />
          ))}
          {isTarget && (
            <img src={d.img} alt="" draggable={false}
              className={`block-img dragging ${d.to + (d.block.bottom - d.block.top) > limit ? "overflow" : ""}`}
              style={{ top: y(d.to - PAD), height: y(d.block.bottom - d.block.top + PAD * 2) }} />
          )}
          {gapLabel && <div className="block-gap" style={{ top: y(d.to) }}>{gapLabel}</div>}
        </>
      )}
    </div>
  );
}
