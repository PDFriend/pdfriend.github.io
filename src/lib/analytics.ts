/**
 * Anonymous usage counting with GoatCounter (https://www.goatcounter.com):
 * free for non-commercial sites, no cookies, no personal data, and never any file contents.
 *
 * To turn it on, set GOATCOUNTER_CODE to the code you chose when signing up
 * (the "pdfriend" in pdfriend.goatcounter.com). Leave it empty to disable counting.
 */
export const GOATCOUNTER_CODE = "ispeakpurebinary";

interface GoatCounter {
  count: (vars: { path: string; title?: string; event?: boolean }) => void;
}
declare global {
  interface Window {
    goatcounter?: GoatCounter & { no_onload?: boolean };
  }
}

const queue: string[] = [];

export function initAnalytics() {
  if (!GOATCOUNTER_CODE || location.hostname === "localhost" || location.hostname === "127.0.0.1") return;
  const s = document.createElement("script");
  s.async = true;
  s.src = "https://gc.zgo.at/count.js";
  s.dataset.goatcounter = `https://${GOATCOUNTER_CODE}.goatcounter.com/count`;
  s.onload = () => queue.splice(0).forEach(send);
  document.head.appendChild(s);
}

function send(name: string) {
  window.goatcounter?.count({ path: name, title: name, event: true });
}

/** Count an action, e.g. "open-file" or "download". Never pass file names or contents. */
export function track(name: string) {
  if (!GOATCOUNTER_CODE) return;
  if (window.goatcounter?.count) send(name);
  else queue.push(name);
}
