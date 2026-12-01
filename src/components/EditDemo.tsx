import { Check, ChevronDown } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * A looping, self-playing demo of editing text: click a line, double-click "12%",
 * delete it, type "27%", press Enter. Purely decorative (aria-hidden).
 */

type Phase =
  | "idle" | "approach" | "hover" | "editing" | "aim" | "selected" | "deleted" | "typing" | "done";

const OLD = "12%";
const NEW = "27%";

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function EditDemo() {
  const [phase, setPhase] = useState<Phase>(reducedMotion() ? "done" : "idle");
  const [typed, setTyped] = useState(reducedMotion() ? NEW : "");
  const [clicking, setClicking] = useState(false);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const boxRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const wordRef = useRef<HTMLSpanElement>(null);

  // Timeline. Each step schedules the next; the whole thing loops.
  useEffect(() => {
    if (reducedMotion()) return;
    const timers: number[] = [];
    let cancelled = false;
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(() => !cancelled && fn(), ms));
    const click = (t: number) => { at(t, () => setClicking(true)); at(t + 140, () => setClicking(false)); };

    const run = () => {
      let t = 0;
      at(t, () => { setPhase("idle"); setTyped(""); });
      at((t += 900), () => setPhase("approach"));
      at((t += 1000), () => setPhase("hover"));
      click((t += 600));
      at((t += 150), () => setPhase("editing"));
      at((t += 700), () => setPhase("aim"));
      click((t += 650));
      click((t += 220));
      at((t += 160), () => setPhase("selected"));
      at((t += 800), () => setPhase("deleted"));
      for (let i = 1; i <= NEW.length; i++) at((t += i === 1 ? 550 : 210), () => { setPhase("typing"); setTyped(NEW.slice(0, i)); });
      at((t += 700), () => setPhase("done"));
      at((t += 3200), run);
    };
    run();
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  }, []);

  // Move the pointer to wherever this phase wants it.
  useLayoutEffect(() => {
    const box = boxRef.current, line = lineRef.current, word = wordRef.current;
    if (!box || !line || !word) return;
    const b = box.getBoundingClientRect();
    const l = line.getBoundingClientRect();
    const w = word.getBoundingClientRect();
    const target = {
      idle: { x: b.width - 40, y: b.height + 10 },
      approach: { x: l.right - b.left - 40, y: l.top - b.top + l.height * 0.6 },
      hover: { x: l.right - b.left - 40, y: l.top - b.top + l.height * 0.6 },
      editing: { x: l.right - b.left - 40, y: l.top - b.top + l.height * 0.6 },
      aim: { x: w.left - b.left + w.width / 2, y: w.top - b.top + w.height * 0.55 },
      selected: { x: w.left - b.left + w.width / 2, y: w.top - b.top + w.height * 0.55 },
      deleted: { x: l.right - b.left - 24, y: l.bottom - b.top + 22 },
      typing: { x: l.right - b.left - 24, y: l.bottom - b.top + 22 },
      done: { x: b.width - 40, y: b.height + 10 },
    }[phase];
    setPointer(target);
  }, [phase]);

  const editing = ["editing", "aim", "selected", "deleted", "typing"].includes(phase);
  const word =
    phase === "selected" ? <mark className="demo-sel">{OLD}</mark>
    : phase === "deleted" || phase === "typing" || phase === "done" ? typed
    : OLD;
  const showCaret = editing && phase !== "selected";
  const step = phase === "done" ? 3 : ["deleted", "typing"].includes(phase) ? 3 : ["aim", "selected"].includes(phase) ? 2 : 1;
  const textCursor = ["aim", "selected"].includes(phase);

  return (
    <div className="demo" aria-hidden>
      <div className="snippet" ref={boxRef}>
        <div className="snippet-title">Quarterly update</div>
        <div className="snippet-line">Prepared for the board on 1 December.</div>
        <div className={`snippet-line demo-line ${phase === "hover" ? "hover" : ""} ${editing ? "editing" : ""} ${phase === "done" ? "done" : ""}`} ref={lineRef}>
          {editing && (
            <div className="demo-bar">
              <span className="demo-font">Original font <ChevronDown size={11} /></span>
              <span className="demo-size">12</span>
              <span className="demo-ok"><Check size={11} /></span>
            </div>
          )}
          Revenue grew by <span className="demo-word" ref={wordRef}>{word}{showCaret && <span className="caret" />}</span> this quarter.
        </div>
        <div className="snippet-line muted">Costs stayed flat, and we hired four engineers.</div>
        <div className={`demo-pointer ${clicking ? "clicking" : ""} ${textCursor ? "ibeam" : ""}`} style={{ transform: `translate(${pointer.x}px, ${pointer.y}px)` }}>
          {textCursor ? (
            <svg width="14" height="22" viewBox="0 0 14 22"><path d="M3 1.5h3.2c.6 0 .8.4.8.9v17.2c0 .5-.2.9-.8.9H3M11 1.5H7.8c-.6 0-.8.4-.8.9v17.2c0 .5.2.9.8.9H11" fill="none" stroke="#2b1d12" strokeWidth="1.6" strokeLinecap="round" /></svg>
          ) : (
            <svg width="20" height="24" viewBox="0 0 20 24"><path d="M2 2l14.5 12.2-6.4.6 3.9 7.4-2.8 1.4-3.9-7.5L2 20.5z" fill="#2b1d12" stroke="#fffdf7" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          )}
        </div>
        <div className={`demo-note ${phase === "done" ? "show" : ""}`}><Check size={13} /> Replaced in the document's own font</div>
      </div>
      <ol className="demo-steps">
        <li className={step === 1 ? "on" : ""}>Click the line</li>
        <li className={step === 2 ? "on" : ""}>Select the words</li>
        <li className={step === 3 ? "on" : ""}>Type the new ones</li>
      </ol>
    </div>
  );
}
