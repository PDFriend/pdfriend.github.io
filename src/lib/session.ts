/**
 * Keeps the open document in this browser's own storage (IndexedDB), so reloading the page
 * picks up where you left off. Nothing leaves the computer. Every call fails quietly when
 * storage is unavailable (private windows, blocked site data).
 */
const DB = "pdfriend";
const STORE = "session";
const KEY = "current";

export interface SavedSession {
  name: string;
  bytes: Uint8Array;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export const saveSession = (s: SavedSession) => withStore<IDBValidKey>("readwrite", (st) => st.put(s, KEY));
export const loadSession = () => withStore<SavedSession>("readonly", (st) => st.get(KEY));
export const clearSession = () => withStore<undefined>("readwrite", (st) => st.delete(KEY));
