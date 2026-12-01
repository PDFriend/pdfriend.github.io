import { useEffect, useRef, useState } from "react";
import { pickFiles, readFile } from "../lib/files";
import { Modal } from "./Modal";
import { track } from "../lib/analytics";
import type { PendingImage } from "./PageView";

type Mode = "draw" | "type" | "upload";

/** Draw, type or upload a signature. Produces a transparent PNG cropped to the ink. */
export function SignaturePad({ onDone, onClose }: { onDone: (img: PendingImage) => void; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("draw");
  const [typed, setTyped] = useState("");
  const [color, setColor] = useState("#3b2416");
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = 1200; c.height = 400;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    if (mode === "type" && typed) {
      ctx.fillStyle = color;
      ctx.font = `150px "Segoe Script", "Brush Script MT", "Snell Roundhand", cursive`;
      ctx.textBaseline = "middle";
      ctx.fillText(typed, 40, 200, 1120);
      setEmpty(false);
    }
  }, [mode, typed, color]);

  const pos = (e: React.PointerEvent): [number, number] => {
    const r = ref.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 1200, ((e.clientY - r.top) / r.height) * 400];
  };

  const finish = () => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++)
        if (data[(y * c.width + x) * 4 + 3] > 10) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 <= x0) return;
    const pad = 8;
    const w = x1 - x0 + pad * 2, h = y1 - y0 + pad * 2;
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    out.getContext("2d")!.drawImage(c, x0 - pad, y0 - pad, w, h, 0, 0, w, h);
    // Synchronous encode, so the dialog closes immediately and the next click lands on the page.
    const bin = atob(out.toDataURL("image/png").split(",")[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    track("signature");
    onDone({ bytes, width: w, height: h, kind: "signature" });
  };

  const upload = async () => {
    const [f] = await pickFiles("image/png,image/jpeg");
    if (!f) return;
    const bytes = await readFile(f);
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
    onDone({ bytes, width: bmp.width, height: bmp.height, kind: "signature" });
  };

  return (
    <Modal title="Your signature" onClose={onClose}>
      <div className="seg">
        {(["draw", "type", "upload"] as Mode[]).map((m) => (
          <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m[0].toUpperCase() + m.slice(1)}</button>
        ))}
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="Ink colour" />
      </div>
      {mode === "upload" ? (
        <div className="drop small" onClick={upload}>Choose a PNG or JPG of your signature</div>
      ) : (
        <>
          {mode === "type" && <input className="full" placeholder="Type your name" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />}
          <canvas
            ref={ref}
            className="sig-canvas"
            onPointerDown={(e) => {
              if (mode !== "draw") return;
              drawing.current = true;
              try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch { /* not all pointers can be captured */ }
              const ctx = ref.current!.getContext("2d")!;
              const [x, y] = pos(e);
              ctx.strokeStyle = color; ctx.lineWidth = 7; ctx.lineCap = "round"; ctx.lineJoin = "round";
              ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y); ctx.stroke();
              setEmpty(false);
            }}
            onPointerMove={(e) => {
              if (!drawing.current) return;
              const ctx = ref.current!.getContext("2d")!;
              const [x, y] = pos(e);
              ctx.lineTo(x, y); ctx.stroke();
            }}
            onPointerUp={() => { drawing.current = false; }}
          />
          <div className="row end">
            <button onClick={() => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setEmpty(true); setTyped(""); }}>Clear</button>
            <button className="primary" disabled={empty} onClick={finish}>Use signature</button>
          </div>
        </>
      )}
      <p className="hint">After choosing, click or drag on the page to place it.</p>
    </Modal>
  );
}
