import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function PasswordPrompt({ name, wrong, onSubmit, onCancel }: { name: string; wrong: boolean; onSubmit: (pw: string) => void; onCancel: () => void }) {
  return (
    <Modal title="Password required" onClose={onCancel}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(new FormData(e.currentTarget).get("pw") as string); }}>
        <p><b>{name}</b> is protected. Enter its password to open it.</p>
        {wrong && <p className="error">That password didn't work.</p>}
        <input name="pw" type="password" autoFocus className="full" />
        <div className="row end"><button type="button" onClick={onCancel}>Cancel</button><button className="primary" type="submit">Open</button></div>
      </form>
    </Modal>
  );
}

/** Asks for a file name before downloading. The ".pdf" ending is added automatically. */
export function SaveDialog({ name, onSave, onCancel, title = "Download PDF", action = "Download" }: {
  name: string; onSave: (name: string) => void; onCancel: () => void; title?: string; action?: string;
}) {
  const base = name.replace(/\.pdf$/i, "");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <Modal title={title} onClose={onCancel}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const v = (new FormData(e.currentTarget).get("name") as string).trim();
        if (v) onSave(v);
      }}>
        <label className="field">
          <span>File name</span>
          <div className="name-input">
            <input ref={ref} name="name" defaultValue={base} autoFocus spellCheck={false} aria-label="File name" />
            <span>.pdf</span>
          </div>
        </label>
        <div className="row end"><button type="button" onClick={onCancel}>Cancel</button><button className="primary" type="submit">{action}</button></div>
      </form>
    </Modal>
  );
}
