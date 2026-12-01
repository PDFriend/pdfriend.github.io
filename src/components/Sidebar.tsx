import { ArrowDown, ArrowUp, Copy, FilePlus2, RotateCcw, RotateCw, Scissors, Trash2 } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { pdf } from "../pdf/client";
import type { DocInfo, OutlineNode, SearchHit } from "../pdf/types";

interface Props {
  doc: DocInfo;
  current: number;
  selected: number[];
  setSelected: (s: number[]) => void;
  goTo: (page: number) => void;
  run: (fn: () => Promise<unknown>, busy?: string) => Promise<boolean>;
  hits: SearchHit[];
  onExtract: (pages: number[]) => void;
}

type Tab = "pages" | "outline" | "search";

export function Sidebar(p: Props) {
  const [tab, setTab] = useState<Tab>("pages");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  useEffect(() => { if (p.hits.length) setTab("search"); }, [p.hits]);

  const n = p.doc.pages.length;
  const targets = p.selected.length ? p.selected : [p.current];

  const click = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && p.selected.length) {
      const last = p.selected[p.selected.length - 1];
      const [a, b] = [Math.min(last, i), Math.max(last, i)];
      p.setSelected([...new Set([...p.selected, ...Array.from({ length: b - a + 1 }, (_, k) => a + k)])]);
    } else if (e.metaKey || e.ctrlKey) {
      p.setSelected(p.selected.includes(i) ? p.selected.filter((x) => x !== i) : [...p.selected, i]);
    } else {
      p.setSelected([i]);
      p.goTo(i);
    }
  };

  const move = (pages: number[], to: number) => {
    const moving = [...pages].sort((a, b) => a - b);
    const rest = Array.from({ length: n }, (_, i) => i).filter((i) => !moving.includes(i));
    const insertAt = rest.filter((i) => i < to).length;
    const order = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
    if (order.every((v, i) => v === i)) return;
    p.run(() => pdf.reorder(order)).then((ok) => ok && p.setSelected(moving.map((_, k) => insertAt + k)));
  };

  return (
    <aside className="sidebar">
      <div className="tabs">
        <button className={tab === "pages" ? "on" : ""} onClick={() => setTab("pages")}>Pages</button>
        <button className={tab === "outline" ? "on" : ""} onClick={() => setTab("outline")}>Bookmarks</button>
        <button className={tab === "search" ? "on" : ""} onClick={() => setTab("search")}>Search</button>
      </div>

      {tab === "pages" && (
        <>
          <div className="page-actions">
            <button title="Rotate left" onClick={() => p.run(() => pdf.rotatePages(targets, -90))}><RotateCcw size={15} /></button>
            <button title="Rotate right" onClick={() => p.run(() => pdf.rotatePages(targets, 90))}><RotateCw size={15} /></button>
            <button title="Move up" disabled={Math.min(...targets) === 0} onClick={() => move(targets, Math.min(...targets) - 1)}><ArrowUp size={15} /></button>
            <button title="Move down" disabled={Math.max(...targets) === n - 1} onClick={() => move(targets, Math.max(...targets) + 2)}><ArrowDown size={15} /></button>
            <button title="Duplicate page" onClick={() => p.run(() => pdf.duplicatePage(targets[0]))}><Copy size={15} /></button>
            <button title="Insert blank page after" onClick={() => p.run(() => pdf.insertBlank(Math.max(...targets) + 1))}><FilePlus2 size={15} /></button>
            <button title="Extract selected pages to a new PDF" onClick={() => p.onExtract(targets)}><Scissors size={15} /></button>
            <button title="Delete pages" className="danger" onClick={() => p.run(() => pdf.deletePages(targets)).then((ok) => ok && p.setSelected([]))}><Trash2 size={15} /></button>
          </div>
          <div className="thumbs">
            {p.doc.pages.map((pg, i) => (
              <div key={i}
                className={`thumb ${p.selected.includes(i) ? "sel" : ""} ${i === p.current ? "cur" : ""} ${dropAt === i ? "drop-before" : ""} ${dropAt === n && i === n - 1 ? "drop-after" : ""}`}
                draggable
                onDragStart={() => setDragFrom(i)}
                onDragOver={(e) => {
                  e.preventDefault();
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setDropAt(e.clientY > r.top + r.height / 2 ? i + 1 : i);
                }}
                onDragEnd={() => { setDragFrom(null); setDropAt(null); }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFrom !== null && dropAt !== null) move(p.selected.includes(dragFrom) ? p.selected : [dragFrom], dropAt);
                  setDragFrom(null);
                  setDropAt(null);
                }}
                onClick={(e) => click(i, e)}
              >
                <Thumb index={i} version={p.doc.version} w={pg.width} h={pg.height} />
                <span>{i + 1}</span>
              </div>
            ))}
          </div>
          <p className="hint">Drag to reorder · Shift/⌘-click to select several</p>
        </>
      )}

      {tab === "outline" && (
        <div className="outline">
          {p.doc.outline.length ? <OutlineList items={p.doc.outline} goTo={p.goTo} /> : <p className="hint">This PDF has no bookmarks.</p>}
        </div>
      )}

      {tab === "search" && (
        <div className="outline">
          {p.hits.length === 0 && <p className="hint">Use the search box at the top.</p>}
          {p.hits.map((h) => (
            <button key={h.page} className="outline-item" onClick={() => p.goTo(h.page)}>
              Page {h.page + 1} <span className="count">{h.rects.length}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

function OutlineList({ items, goTo }: { items: OutlineNode[]; goTo: (p: number) => void }) {
  return (
    <ul>
      {items.map((it, i) => (
        <li key={i}>
          <button className="outline-item" disabled={it.page < 0} onClick={() => goTo(it.page)}>{it.title}</button>
          {it.children.length > 0 && <OutlineList items={it.children} goTo={goTo} />}
        </li>
      ))}
    </ul>
  );
}

const Thumb = memo(function Thumb({ index, version, w, h }: { index: number; version: number; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const t = setTimeout(() => {
      pdf.render(index, 150 / Math.max(w, h) * 1.5).then((r) => {
        const c = ref.current;
        if (cancelled || !c) return;
        c.width = r.width;
        c.height = r.height;
        c.getContext("2d")!.putImageData(new ImageData(r.pixels as ImageDataArray, r.width, r.height), 0, 0);
      }).catch(() => {});
    }, 120);
    return () => { cancelled = true; clearTimeout(t); };
  }, [visible, index, version, w, h]);
  const max = 130;
  const sc = max / Math.max(w, h);
  return <canvas ref={ref} style={{ width: w * sc, height: h * sc }} />;
});
