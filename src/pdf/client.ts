import type { WorkerApi } from "./worker";

type Async<T> = {
  [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<R> : never;
};

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function start() {
  if (ready) return ready;
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  ready = new Promise((resolve, reject) => {
    worker!.onmessage = (e) => {
      const msg = e.data;
      if (msg.ready) return resolve();
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if ("error" in msg) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    };
    worker!.onerror = (e) => reject(new Error(e.message || "The PDF engine failed to load."));
  });
  return ready;
}

/** Calls into the MuPDF worker. Every method returns a promise. */
export const pdf = new Proxy({} as Async<WorkerApi>, {
  get(_t, method: string) {
    return async (...args: unknown[]) => {
      await start();
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker!.postMessage({ id, method, args });
      });
    };
  },
});

export function warmUp() {
  return start();
}
