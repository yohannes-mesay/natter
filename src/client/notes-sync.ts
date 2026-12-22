import { drawingsKey, type NotePayload, type NoteView } from "@/lib/note";
import { ApiFailure, api } from "./api";
import { outboxAll, outboxGet, outboxPut, outboxRemoveIfSeq, type OutboxEntry } from "./outbox";

/**
 * Sends pages to the server without ever losing words.
 *
 *  1. Every save is written to the encrypted local outbox first.
 *  2. One sender per page at a time; if you keep typing, the newest text is sent next.
 *  3. Offline, locked, or signed out: the entry simply stays in the outbox and is retried.
 *  4. If another device saved the same page first, your words become a separate page.
 *  5. Every save carries a random label. If a reply gets lost, the label tells us that the save
 *     already on the server is our own, so it is never mistaken for another device's.
 *  6. Drawings the server already has aren't sent again.
 */

export type SaveResult =
  | { status: "saved"; version: number }
  | { status: "queued"; reason: "offline" | "locked" | "signed_out" | "error" }
  | { status: "copied"; newId: string; version: number };

export interface SaveInput {
  id: string;
  baseVersion: number;
  payload: NotePayload;
  createdAt: string;
  /** Ask the server to keep the page as it is now among its earlier versions. */
  keepVersion?: boolean;
}

const versions = new Map<string, number>(); // latest version of each page this tab knows about
const drawings = new Map<string, Set<string>>(); // page id → the drawings ("id:rev") the server already has
const labels = new Map<string, string[]>(); // page id → the labels of our own recent saves
const running = new Map<string, Promise<SaveResult>>();
const again = new Set<string>();
const listeners = new Set<(id: string, result: SaveResult) => void>();

const revs = (payload: NotePayload | null | undefined) => new Set((payload?.blocks ?? []).map((b) => `${b.id}:${b.rev}`));

/** Learn what the server holds, from a page it just gave us. */
export function rememberNote(note: Pick<NoteView, "id" | "version" | "payload">) {
  versions.set(note.id, note.version);
  drawings.set(note.id, revs(note.payload));
}
export const knownVersion = (id: string) => versions.get(id);

/** Called whenever a page has been sent (or queued) in the background. */
export function onSaveResult(fn: (id: string, result: SaveResult) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export async function saveNote(input: SaveInput): Promise<SaveResult> {
  await outboxPut(input);
  return run(input.id);
}

function run(id: string): Promise<SaveResult> {
  const inFlight = running.get(id);
  if (inFlight) {
    again.add(id); // the running loop will pick up the newer text
    return inFlight;
  }
  const p = loop(id).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

async function loop(id: string): Promise<SaveResult> {
  let last: SaveResult = { status: "saved", version: versions.get(id) ?? 0 };
  for (let guard = 0; guard < 20; guard++) {
    again.delete(id);
    const entry = await outboxGet(id);
    if (!entry) return last;
    const result = await send(entry);
    if (result === "retry") continue;
    last = result;
    for (const l of listeners) l(id, result);
    if (result.status !== "saved") return result;
    if (!again.has(id) && !(await outboxGet(id))) return result;
  }
  return last;
}

/** The request for one save: without the drawings the server already has, and with our label on it. */
function request(e: OutboxEntry) {
  const has = drawings.get(e.id);
  const payload: NotePayload =
    has?.size && e.payload.blocks
      ? {
          ...e.payload,
          blocks: e.payload.blocks.map((b) => {
            if (!has.has(`${b.id}:${b.rev}`)) return b;
            const { items: _known, ...light } = b;
            return light;
          }),
        }
      : e.payload;
  labels.set(e.id, [...(labels.get(e.id) ?? []), e.saveId].slice(-12));
  return { baseVersion: versions.get(e.id) ?? e.baseVersion, payload, createdAt: e.createdAt, saveId: e.saveId, ...(e.keepVersion ? { keepVersion: true } : {}) };
}

interface Arrived {
  version?: number | null;
  lastSave?: string;
}

/**
 * The server already holds a newer version than we thought. If the last save was ours (its reply got lost),
 * learn its version and carry on. Returns null if someone else made it.
 */
async function recogniseOwnSave(e: OutboxEntry, s: Arrived): Promise<SaveResult | "retry" | null> {
  if (!s.lastSave || !s.version || !(labels.get(e.id) ?? []).includes(s.lastSave)) return null;
  versions.set(e.id, s.version);
  if (s.lastSave === e.saveId) {
    drawings.set(e.id, revs(e.payload));
    await outboxRemoveIfSeq(e.id, e.seq);
    return { status: "saved", version: s.version };
  }
  drawings.delete(e.id); // not sure which drawings went along with it: send them all once more
  return "retry";
}

async function send(e: OutboxEntry): Promise<SaveResult | "retry"> {
  const body = request(e);
  try {
    // Saves never count as "the user is here": they also run by themselves (retries every 20 s, the save when the
    // app is hidden), and a page stuck in the queue would then keep the lock open for ever. The session
    // provider reports real typing and tapping instead.
    const res = await api<{ status: string } & Arrived>("PUT", `/api/notes/${e.id}`, { body });
    if (res.status === "exists") {
      // An earlier attempt already created the page (the reply was lost). Put the newest text on top.
      const own = await recogniseOwnSave(e, res);
      if (own) return own;
      if (body.baseVersion !== 0) return { status: "queued", reason: "error" };
      versions.set(e.id, res.version ?? 1);
      drawings.delete(e.id);
      return "retry";
    }
    const version = res.version ?? body.baseVersion + 1;
    versions.set(e.id, version);
    drawings.set(e.id, revs(e.payload));
    await outboxRemoveIfSeq(e.id, e.seq);
    return { status: "saved", version };
  } catch (err) {
    if (!(err instanceof ApiFailure)) return { status: "queued", reason: "offline" };
    if (err.status === 423) return { status: "queued", reason: "locked" };
    if (err.status === 401) return { status: "queued", reason: "signed_out" };
    if (err.code === "drawings_needed") {
      // The server doesn't have a drawing we thought it had. Send the page again in full.
      return drawings.delete(e.id) ? "retry" : { status: "queued", reason: "error" };
    }
    if (err.status === 409) {
      const own = await recogniseOwnSave(e, { version: err.data?.currentVersion, lastSave: err.data?.lastSave });
      if (own) return own;
    }
    if (err.status === 409 || err.status === 404) return resolveConflict(e);
    return { status: "queued", reason: "error" };
  }
}

const sameContent = (a: NotePayload | null, b: NotePayload) => a?.body === b.body && drawingsKey(a.blocks) === drawingsKey(b.blocks);

/** Another device saved this page first (or it was deleted). Never overwrite, never lose yours. */
async function resolveConflict(e: OutboxEntry): Promise<SaveResult> {
  try {
    const theirs = await api<NoteView>("GET", `/api/notes/${e.id}`);
    if (sameContent(theirs.payload, e.payload)) {
      // The same words and drawings are there already.
      rememberNote(theirs);
      await outboxRemoveIfSeq(e.id, e.seq);
      return { status: "saved", version: theirs.version };
    }
  } catch (err) {
    if (err instanceof ApiFailure && err.status === 423) return { status: "queued", reason: "locked" };
    if (!(err instanceof ApiFailure)) return { status: "queued", reason: "offline" };
    // 404: the page was deleted on another device; fall through and keep our words as a new page.
  }
  const newId = crypto.randomUUID();
  const payload: NotePayload = { ...e.payload, tags: [...new Set([...e.payload.tags, "conflict-copy"])] };
  try {
    await api("PUT", `/api/notes/${newId}`, { body: { baseVersion: 0, payload, createdAt: e.createdAt } });
    versions.set(newId, 1);
    drawings.set(newId, revs(payload));
    await outboxRemoveIfSeq(e.id, e.seq);
    return { status: "copied", newId, version: 1 };
  } catch (err) {
    if (err instanceof ApiFailure && err.status === 423) return { status: "queued", reason: "locked" };
    return { status: "queued", reason: err instanceof ApiFailure ? "error" : "offline" };
  }
}

/** Tries to send everything waiting in the outbox. Safe to call any time, as often as you like. */
export async function drainOutbox(): Promise<number> {
  let remaining = 0;
  for (const entry of await outboxAll()) {
    const result = await run(entry.id);
    if (result.status === "queued") remaining++;
  }
  return remaining;
}

const KEEPALIVE_MAX = 60_000; // browsers stop "keepalive" requests at 64 KB

/** Best-effort send for the moment the page is being hidden or closed. */
export async function sendBeforeLeaving(input: SaveInput): Promise<void> {
  const entry = await outboxPut(input); // the durable copy first; the next visit sends it if the request below doesn't make it
  if (running.has(input.id)) return void again.add(input.id); // a save is on its way; it will pick this one up
  try {
    const body = JSON.stringify(request(entry));
    void fetch(`/api/notes/${input.id}`, {
      method: "PUT",
      keepalive: new Blob([body]).size <= KEEPALIVE_MAX,
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body,
    }).catch(() => undefined);
  } catch {
    /* the outbox has it */
  }
}

/** Tests only: forget everything this tab knows, as if the app had just been opened. */
export function resetSyncForTests() {
  versions.clear();
  drawings.clear();
  labels.clear();
  running.clear();
  again.clear();
}
