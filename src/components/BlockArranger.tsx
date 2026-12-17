import { GripVertical, Link2, Scissors } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { pdf } from "../pdf/client";

interface Block { top: number; bottom: number; lines?: [number, number][] }
interface Placed extends Block { to: number }

const PAD = 3; // points of breathing room drawn around each block

/**
 * Where everything on a page ends up when `incoming` is dropped there at `to`.
 * `skip` is the index of the dragged block when it came from this same page.
 * Other blocks stay put unless they'd overlap; then they're pushed down just enough,
 * keeping their original spacing to each other. Dropping above another block reorders them.
 */
function resolve(blocks: Block[], incoming: Block, to: number, skip: number | null) {
  const items = blocks.map((b, k) => ({ ...b, to: b.top, k })).filter((b) => b.k !== skip);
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
  const byK = new Map(items.map((x) => [x.k, x.to]));
  return { own: blocks.map((b, k) => (k === skip ? null : { ...b, to: byK.get(k)! })), to: drag.to };
}

// ---- drag state shared by every page, so a block can be carried from one page to another

interface PageReg { blocks: Block[]; limit: number; el: HTMLElement | null; canvas: HTMLCanvasElement | null }
const pages = new Map<number, PageReg>();

interface Drag {
  src: number;
  i: number;
  block: Block;
  target: number;
  to: number; // new top of the dragged block on the target page
  own: (Placed | null)[]; // target page's own blocks after making room
  committing: boolean; // dropped; waiting for the redrawn pages
}
let drag: Drag | null = null;
const listeners = new Set<() => void>();
const setDrag = (d: Drag | null) => { drag = d; listeners.forEach((l) => l()); };
/** True while a block is being dragged (other shortcuts should stay out of the way). */
export const isDraggingBlock = () => drag !== null;
function useDrag() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { listeners.add(force); return () => { listeners.delete(force); }; }, []);
  return drag;
}

/** Wait until the given pages have been redrawn (or give up after a while). */
function waitForRender(indices: number[], timeout = 4000) {
  return new Promise<void>((resolve) => {
    const left = new Set(indices);
    const done = () => { window.removeEventListener("pdfriend:rendered", on); clearTimeout(t); resolve(); };
    const on = (e: Event) => {
      left.delete((e as CustomEvent<{ index: number }>).detail.index);
      if (!left.size) done();
    };
    const t = setTimeout(done, timeout);
    window.addEventListener("pdfriend:rendered", on);
  });
}

const inches = (pt: number) => `${(Math.round((pt / 72) * 20) / 20).toFixed(2).replace(/\.?0+$/, "")} in`;

/** A block's picture, copied straight from a page's rendered canvas (no image encoding). */
const BlockPic = memo(function BlockPic({ from, block, scale, className, top }: {
  from: HTMLCanvasElement | null; block: Block; scale: number; className: string; top: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = (block.bottom - block.top + PAD * 2) * scale;
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c || !from || !from.clientWidth) return;
    const ratio = from.width / from.clientWidth;
    c.width = from.width;
    c.height = Math.max(1, Math.round(h * ratio));
    c.getContext("2d")!.drawImage(from, 0, Math.max(0, (block.top - PAD) * scale * ratio), from.width, c.height, 0, 0, c.width, c.height);
  }, [from, block.top, block.bottom, scale, h]);
  return <canvas ref={ref} className={className} style={{ top, height: h }} />;
});

interface Props {
  index: number;
  scale: number;
  rev: string;
  keepFooters: boolean; // refetch blocks when this changes
  canvas: React.RefObject<HTMLCanvasElement | null>;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
}

/** Drag questions and paragraphs up and down a page, or onto the previous or next page. */
export function BlockArranger({ index, scale, rev, canvas, run, keepFooters }: Props) {
  const [raw, setRaw] = useState<Block[]>([]);
  // The user's own corrections to the detected blocks: split points (between two lines) and
  // joins (a block merged into the one above). They last until the page changes.
  const [cuts, setCuts] = useState<number[]>([]);
  const [joins, setJoins] = useState<number[]>([]);
  const blocks = useMemo(() => {
    const near = (list: number[], y: number) => list.some((v) => Math.abs(v - y) < 0.6);
    const split = raw.flatMap((b) => {
      const ls = b.lines?.length ? b.lines : [[b.top, b.bottom] as [number, number]];
      const parts: [number, number][][] = [[ls[0]]];
      for (let i = 1; i < ls.length; i++) {
        if (near(cuts, (ls[i - 1][1] + ls[i][0]) / 2)) parts.push([]);
        parts[parts.length - 1].push(ls[i]);
      }
      return parts.map((p) => ({ top: p[0][0], bottom: Math.max(...p.map((l) => l[1])), lines: p }));
    });
    const out: Block[] = [];
    for (const b of split) {
      const last = out[out.length - 1];
      if (last && near(joins, b.top)) out[out.length - 1] = { top: last.top, bottom: Math.max(last.bottom, b.bottom), lines: [...(last.lines ?? []), ...(b.lines ?? [])] };
      else out.push(b);
    }
    return out;
  }, [raw, cuts, joins]);
  const [limit, setLimit] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const d = useDrag();
  // Once this page has been redrawn after a drop, its preview overlay is no longer needed.
  const [renderedFor, setRenderedFor] = useState<Drag | null>(null);
  useEffect(() => {
    if (!d?.committing) return;
    const on = (e: Event) => { if ((e as CustomEvent<{ index: number }>).detail.index === index) setRenderedFor(d); };
    window.addEventListener("pdfriend:rendered", on);
    return () => window.removeEventListener("pdfriend:rendered", on);
  }, [d, index]);

  useEffect(() => {
    let cancelled = false;
    pdf.pageBlocks(index)
      .then((r) => { if (!cancelled) { setRaw(r.blocks); setCuts([]); setJoins([]); setLimit(r.limit); setError(null); } })
      .catch((e) => { if (!cancelled) { setRaw([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { cancelled = true; };
  }, [index, rev, keepFooters]);

  // Register this page so a drag that started elsewhere can land here.
  useEffect(() => {
    const el = rootRef.current;
    pages.set(index, { blocks, limit, el, canvas: canvas.current });
    return () => { if (pages.get(index)?.el === el) pages.delete(index); };
  });

  const startDrag = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0 || drag) return;
    e.stopPropagation();
    e.preventDefault();
    const block = blocks[i];
    const grab = (e.clientY - rootRef.current!.getBoundingClientRect().top) / scale - block.top;
    let lastX = e.clientX, lastY = e.clientY;
    let current: Drag = {
      src: index, i, block, target: index, to: block.top, committing: false,
      own: blocks.map((b, k) => (k === i ? null : { ...b, to: b.top })),
    };
    setDrag(current);
    // Hold on to the pointer so releasing it outside the window still ends the drag.
    const root = rootRef.current!;
    try { root.setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }

    let queued = false;
    const update = () => {
      if (ended) return;
      queued = false;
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
    const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };

    // Scroll the document when dragging near the top or bottom edge.
    const scroller = rootRef.current!.closest(".scroller") as HTMLElement | null;
    let raf = 0;
    const tick = () => {
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 70;
        const v = lastY < r.top + edge ? -Math.ceil((r.top + edge - lastY) / 4) : lastY > r.bottom - edge ? Math.ceil((lastY - (r.bottom - edge)) / 4) : 0;
        if (v) { scroller.scrollTop += v; schedule(); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const move = (ev: PointerEvent) => {
      // No button held any more: the release happened somewhere we didn't hear about. Drop here.
      if (ev.pointerType === "mouse" && ev.buttons === 0) { finish(true); return; }
      lastX = ev.clientX; lastY = ev.clientY; schedule();
    };
    let ended = false;
    const finish = async (commit: boolean) => {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key, true);
      try { root.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      const c = current;
      const moved = c.target !== c.src || c.own.some((m) => m && Math.abs(m.to - m.top) > 0.5) || Math.abs(c.to - c.block.top) > 0.5;
      if (!commit || !moved) return setDrag(null);
      // Keep showing the result until the redrawn pages arrive, so nothing blinks out.
      setDrag({ ...c, committing: true });
      // Only pages that are on screen (mounted) will redraw; don't wait for the others.
      const rendered = waitForRender([...new Set([c.src, c.target])].filter((p) => pages.has(p)), 2500);
      // Never leave the page stuck waiting, whatever happens below.
      const safety = setTimeout(() => { if (drag?.committing) setDrag(null); }, 10000);
      const ok = c.target === c.src
        ? await run(() => pdf.arrangeBlocks(c.src, c.own.map((m, k) => m ?? { ...blocks[k], to: c.to })), "Moving")
        : await run(() => pdf.moveBlock(c.src, c.block, c.target, c.own.filter((m): m is Placed => m !== null), c.to), `Moving to page ${c.target + 1}`);
      if (ok) await rendered;
      clearTimeout(safety);
      setDrag(null);
    };
    const up = () => { finish(true); };
    const cancel = () => { finish(false); };
    // A click while a drag is somehow still going drops the block where it's shown.
    const down = (ev: PointerEvent) => { ev.stopPropagation(); ev.preventDefault(); finish(true); };
    // Esc cancels the drag only (it shouldn't also switch tools), so catch it first.
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key, true);
  };

  // Arrow keys nudge a block by 1/4 inch (Shift: 1 inch) within its page.
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const step = (e.shiftKey ? 72 : 18) * (e.key === "ArrowUp" ? -1 : 1);
    const r = resolve(blocks, blocks[i], Math.max(PAD, blocks[i].top + step), i);
    run(() => pdf.arrangeBlocks(index, r.own.map((m, k) => m ?? { ...blocks[k], to: r.to })), "Moving");
  };

  const y = (pt: number) => pt * scale;
  if (error) return <div className="arrange-note">{error}</div>;

  const isTarget = d?.target === index;
  const isSource = d?.src === index;
  const myCanvas = canvas.current;
  const srcCanvas = d ? (d.src === index ? myCanvas : pages.get(d.src)?.canvas ?? null) : null;

  // Gap above the dragged block, measured to whatever now sits above it.
  let gapLabel: string | null = null;
  if (d && isTarget && !d.committing) {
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
          {/* Split between any two lines of this block */}
          {(b.lines ?? []).slice(1).map((l, k) => {
            const mid = ((b.lines![k][1]) + l[0]) / 2;
            return (
              <button key={k} className="block-split" style={{ top: y(mid - (b.top - PAD)) - 7 }}
                title="Split the block here" aria-label="Split the block here"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  // Undo any join at this spot, and cut here (the cut matters when both lines
                  // were detected as one block).
                  setJoins((js) => js.filter((j) => Math.abs(j - l[0]) >= 0.6));
                  setCuts((c) => [...c, mid]);
                }}>
                <Scissors size={12} />
              </button>
            );
          })}
          {i > 0 && (
            <button className="block-join" title="Join with the block above" onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); setJoins((j) => [...j, b.top]); setCuts((c) => c.filter((v) => !(v > blocks[i - 1].bottom - 0.5 && v < b.top + 0.5))); }}>
              <Link2 size={12} /> Join ↑
            </button>
          )}
        </div>
      ))}

      {d && (isTarget || isSource) && !(d.committing && renderedFor === d) && (
        <>
          {isTarget && !d.committing && <div className="block-limit" style={{ top: y(limit) }}><span>page ends here</span></div>}
          {/* the dragged block leaves its old spot */}
          {isSource && (
            <div className="block-cover" style={{ top: y(d.block.top - PAD), height: y(d.block.bottom - d.block.top + PAD * 2) }} />
          )}
          {/* this page's blocks that had to move to make room */}
          {isTarget && d.own.map((m, k) => m && Math.abs(m.to - m.top) > 0.1 && (
            <div key={`c${k}`} className="block-cover" style={{ top: y(m.top - PAD), height: y(m.bottom - m.top + PAD * 2) }} />
          ))}
          {isTarget && d.own.map((m, k) => m && Math.abs(m.to - m.top) > 0.1 && (
            <BlockPic key={`i${k}`} from={myCanvas} block={m} scale={scale} top={y(m.to - PAD)}
              className={`block-img ${m.to + (m.bottom - m.top) > limit ? "overflow" : ""}`} />
          ))}
          {isTarget && (
            <BlockPic from={srcCanvas} block={d.block} scale={scale} top={y(d.to - PAD)}
              className={`block-img ${d.committing ? "" : "dragging"} ${d.to + (d.block.bottom - d.block.top) > limit ? "overflow" : ""}`} />
          )}
          {gapLabel && <div className="block-gap" style={{ top: y(d.to) }}>{gapLabel}</div>}
        </>
      )}
    </div>
  );
}
