import type { NotePayload } from "@/lib/note";

/**
 * The outbox: every save lands here FIRST, then goes to the server. If the connection drops,
 * the page is locked, or the tab dies, the words are still on the device and get sent later.
 *
 * Entries are encrypted with a random device key that the browser keeps non-extractable
 * (page scripts can use it but cannot read or copy it), so a copy of the browser's storage
 * on its own doesn't reveal unsent text.
 */

export interface OutboxEntry {
  id: string;
  /** Bumped on every save so a newer save is never mistaken for the one that was just sent. */
  seq: number;
  /** Random label for this save, so we can recognise it on the server if the reply gets lost. */
  saveId: string;
  baseVersion: number;
  payload: NotePayload;
  createdAt: string;
  keepVersion?: boolean;
}

interface StoredEntry {
  id: string;
  seq: number;
  saveId?: string;
  baseVersion: number;
  createdAt: string;
  keepVersion?: boolean;
  iv: Uint8Array;
  data: ArrayBuffer;
}

const DB_NAME = "natter-local";
const OUTBOX = "outbox";
const KEYS = "keys";

let dbPromise: Promise<IDBDatabase | null> | undefined;
const memory = new Map<string, StoredEntry>(); // fallback when IndexedDB is unavailable
let memoryKey: CryptoKey | undefined;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(OUTBOX, { keyPath: "id" });
      req.result.createObjectStore(KEYS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function deviceKey(): Promise<CryptoKey> {
  const db = await openDb();
  if (!db) {
    memoryKey ??= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    return memoryKey;
  }
  const existing = (await request(db.transaction(KEYS, "readonly").objectStore(KEYS).get("device"))) as CryptoKey | undefined;
  if (existing) return existing;
  const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  try {
    await request(db.transaction(KEYS, "readwrite").objectStore(KEYS).add(fresh, "device"));
    return fresh;
  } catch {
    // Another tab created it first; use theirs.
    return (await request(db.transaction(KEYS, "readonly").objectStore(KEYS).get("device"))) as CryptoKey;
  }
}

let lastSeq = 0;
const nextSeq = () => (lastSeq = Math.max(lastSeq + 1, Date.now()));

const enc = new TextEncoder();
const dec = new TextDecoder();

async function seal(entry: OutboxEntry): Promise<StoredEntry> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(entry.id) },
    await deviceKey(),
    enc.encode(JSON.stringify(entry.payload)),
  );
  const { payload: _sealed, ...open } = entry;
  return { ...open, iv, data };
}

async function unseal(s: StoredEntry): Promise<OutboxEntry | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: s.iv as BufferSource, additionalData: enc.encode(s.id) },
      await deviceKey(),
      s.data,
    );
    const { iv: _iv, data: _data, ...open } = s;
    return { ...open, saveId: s.saveId ?? crypto.randomUUID(), payload: JSON.parse(dec.decode(plain)) };
  } catch {
    return null; // unreadable (e.g. the device key was cleared): nothing we can do with it
  }
}

/** Stores the latest unsent state of a page, replacing an older unsent one. */
export async function outboxPut(input: Omit<OutboxEntry, "seq" | "saveId">): Promise<OutboxEntry> {
  const entry: OutboxEntry = { ...input, seq: nextSeq(), saveId: crypto.randomUUID() };
  const stored = await seal(entry);
  const db = await openDb();
  if (!db) memory.set(stored.id, stored);
  else await request(db.transaction(OUTBOX, "readwrite").objectStore(OUTBOX).put(stored));
  return entry;
}

export async function outboxGet(id: string): Promise<OutboxEntry | null> {
  const db = await openDb();
  const stored = db
    ? ((await request(db.transaction(OUTBOX, "readonly").objectStore(OUTBOX).get(id))) as StoredEntry | undefined)
    : memory.get(id);
  return stored ? unseal(stored) : null;
}

export async function outboxAll(): Promise<OutboxEntry[]> {
  const db = await openDb();
  const stored = db
    ? ((await request(db.transaction(OUTBOX, "readonly").objectStore(OUTBOX).getAll())) as StoredEntry[])
    : [...memory.values()];
  const entries = await Promise.all(stored.map(unseal));
  return entries.filter((e): e is OutboxEntry => e !== null).sort((a, b) => a.seq - b.seq);
}

/** Removes the entry, but only if nothing newer has been saved since `seq` was sent. */
export async function outboxRemoveIfSeq(id: string, seq: number): Promise<void> {
  const db = await openDb();
  if (!db) {
    if (memory.get(id)?.seq === seq) memory.delete(id);
    return;
  }
  const tx = db.transaction(OUTBOX, "readwrite");
  const store = tx.objectStore(OUTBOX);
  const current = (await request(store.get(id))) as StoredEntry | undefined;
  if (current && current.seq === seq) await request(store.delete(id));
}

export async function outboxCount(): Promise<number> {
  const db = await openDb();
  if (!db) return memory.size;
  return request(db.transaction(OUTBOX, "readonly").objectStore(OUTBOX).count());
}

/** Forget everything unsent (used when you sign out on purpose). */
export async function outboxClear(): Promise<void> {
  const db = await openDb();
  memory.clear();
  if (db) await request(db.transaction(OUTBOX, "readwrite").objectStore(OUTBOX).clear());
}
