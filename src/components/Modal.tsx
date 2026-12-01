import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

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
