import { and, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { noteVersions, notes } from "@/db/schema";
import { MAX_ITEMS, readItems } from "@/lib/ink";
import { MAX_BODY_CHARS, snippet, type DrawingBlock, type NotePayload, type NoteView } from "@/lib/note";
import { now } from "./clock";
import { DecryptionError, decryptDrawings, decryptNote, encryptDrawings, encryptNote, type NoteContext, type StoredDrawings } from "./crypto";
import { assertKeyHealthy } from "./keycheck";

export type { NoteView };
export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

const inkId = z.string().regex(/^[a-z0-9]{1,24}$/);
const coordinate = z.number().min(-1e6).max(1e6);

const drawingSchema = z
  .object({
    type: z.literal("drawing"),
    id: inkId,
    rev: inkId,
    box: z.object({ x: coordinate, y: coordinate, w: coordinate, h: coordinate }).strict(),
    text: z.string().max(4000),
    thumb: z.string().max(3000).regex(/^[Ml\d\s-]*$/),
    /** May be left out when the server already has this exact revision. */
    items: z.array(z.record(z.string(), z.unknown())).max(MAX_ITEMS).optional(),
  })
  .strict();

export const notePayloadSchema = z
  .object({
    v: z.literal(1),
    title: z.string().max(200),
    body: z.string().max(MAX_BODY_CHARS),
    tags: z.array(z.string().min(1).max(64)).max(50),
    kind: z.enum(["note", "reading"]),
    source: z.object({ url: z.string().max(2000).optional(), title: z.string().max(500).optional() }).optional(),
    pinned: z.literal(true).optional(),
    blocks: z
      .array(drawingSchema)
      .max(40, "A page can hold 40 drawings")
      .refine((b) => new Set(b.map((d) => d.id)).size === b.length, "Two drawings share an id")
      .optional(),
  })
  .strict();

// ───────────────────────── words and drawings are stored apart ─────────────────────────

interface Separated {
  /** The page without the drawings' contents: what lists need. */
  page: NotePayload;
  drawings: StoredDrawings;
  /** Drawings the client left out because the server should already have them. */
  missing: DrawingBlock[];
}

function separate(payload: NotePayload): Separated {
  const { blocks, ...words } = payload;
  if (!blocks?.length) return { page: words, drawings: {}, missing: [] };
  const drawings: StoredDrawings = {};
  const missing: DrawingBlock[] = [];
  const light = blocks.map(({ items, ...rest }) => {
    if (items) drawings[rest.id] = { rev: rest.rev, items: readItems(items) };
    else missing.push(rest);
    return rest;
  });
  return { page: { ...words, blocks: light }, drawings, missing };
}

interface DrawingColumns {
  drawingsCiphertext: Buffer | null;
  drawingsKeyVersion: number | null;
}
const NO_DRAWINGS: DrawingColumns = { drawingsCiphertext: null, drawingsKeyVersion: null };

function sealDrawings(drawings: StoredDrawings, ctx: NoteContext): DrawingColumns {
  if (!Object.keys(drawings).length) return NO_DRAWINGS;
  const { ciphertext, keyVersion } = encryptDrawings(drawings, ctx);
  return { drawingsCiphertext: ciphertext, drawingsKeyVersion: keyVersion };
}

function openDrawings(row: DrawingColumns, ctx: NoteContext): StoredDrawings {
  return row.drawingsCiphertext && row.drawingsKeyVersion !== null ? decryptDrawings(row.drawingsCiphertext, row.drawingsKeyVersion, ctx) : {};
}

type SealedRow = { ciphertext: Buffer; keyVersion: number } & Partial<DrawingColumns>;

/** Decrypts a stored page. With the drawings' columns present, their contents are put back in place. */
function openPage(row: SealedRow, ctx: NoteContext): NotePayload {
  const page = decryptNote(row.ciphertext, row.keyVersion, ctx);
  if (!page.blocks?.length || row.drawingsCiphertext === undefined) return page;
  const stored = openDrawings({ drawingsCiphertext: row.drawingsCiphertext, drawingsKeyVersion: row.drawingsKeyVersion ?? null }, ctx);
  return { ...page, blocks: page.blocks.map((b) => ({ ...b, items: stored[b.id]?.items ?? [] })) };
}

// ───────────────────────── creating ─────────────────────────

/** Trust the device's "written at" time (so offline pages keep their real date), within sane limits. */
function clampCreatedAt(claim: Date | undefined): Date {
  const t = now();
  if (!claim || Number.isNaN(claim.getTime())) return t;
  if (claim.getTime() > t.getTime() + 5 * MIN_MS) return t;
  if (claim.getTime() < t.getTime() - 400 * DAY_MS) return t;
  return claim;
}

export type CreateResult = { status: "created"; version: number } | { status: "exists" } | { status: "missing_drawings" };

export interface CreateOptions {
  /** When it was written on the device (matters for pages written offline). */
  createdAt?: Date;
  /** Pass the session id when the app is locked, so that session can keep writing to this page. */
  lockedWriteSession?: string;
  saveId?: string;
}

/** Idempotent: creating an id that already exists changes nothing and reveals nothing. */
export async function createNote(db: Db, userId: string, id: string, payload: NotePayload, opts: CreateOptions = {}): Promise<CreateResult> {
  return insertNote(db, userId, id, payload, clampCreatedAt(opts.createdAt), now(), opts);
}

/**
 * Restores a page from a backup file. Unlike a normal save it keeps the page's ORIGINAL dates
 * (a normal save re-dates very old pages, to guard against a wrong phone clock), and it never
 * overwrites: an id that already exists is left exactly as it is.
 */
export async function importNote(db: Db, userId: string, id: string, payload: NotePayload, createdAt: Date, updatedAt: Date): Promise<CreateResult> {
  const t = now();
  const notInFuture = (d: Date) => (d.getTime() > t.getTime() + 5 * MIN_MS ? t : d);
  const created = notInFuture(createdAt);
  const updated = notInFuture(updatedAt.getTime() < created.getTime() ? created : updatedAt);
  return insertNote(db, userId, id, payload, created, updated);
}

async function insertNote(db: Db, userId: string, id: string, payload: NotePayload, createdAt: Date, updatedAt: Date, opts: CreateOptions = {}): Promise<CreateResult> {
  await assertKeyHealthy(db);
  const ctx = { userId, noteId: id };
  const { page, drawings, missing } = separate(payload);
  if (missing.length) return { status: "missing_drawings" };
  const inserted = await db
    .insert(notes)
    .values({ id, userId, ...encryptNote(page, ctx), ...sealDrawings(drawings, ctx), version: 1, saveId: opts.saveId ?? null, createdAt, updatedAt, lockedWriteSession: opts.lockedWriteSession ?? null })
    .onConflictDoNothing()
    .returning({ version: notes.version });
  return inserted.length ? { status: "created", version: 1 } : { status: "exists" };
}

// ───────────────────────── changing ─────────────────────────

export type UpdateResult =
  | { status: "updated"; version: number; updatedAt: string }
  | { status: "conflict"; currentVersion: number; lastSave?: string }
  | { status: "not_found" }
  /** A drawing was left out that the server doesn't have: send the page again in full. */
  | { status: "missing_drawings" };

export interface UpdateOptions {
  /**
   * The app is locked: only a page this very session created while locked may be changed.
   * Anything else reports "not_found", the same as a page that doesn't exist.
   */
  onlyLockedWriteBy?: string;
  /** Keep the page as it is now as an earlier version, whatever the usual rules say. */
  keepVersion?: boolean;
  saveId?: string;
}

/** What a device needs to recognise its own save: the version, and the label of the last save. */
export async function saveState(db: Db, userId: string, id: string, onlyLockedWriteBy?: string): Promise<{ version: number; lastSave?: string } | null> {
  const [row] = await db
    .select({ version: notes.version, saveId: notes.saveId })
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.userId, userId), isNull(notes.deletedAt), ...(onlyLockedWriteBy ? [eq(notes.lockedWriteSession, onlyLockedWriteBy)] : [])))
    .limit(1);
  return row ? { version: row.version, ...(row.saveId ? { lastSave: row.saveId } : {}) } : null;
}

/** Optimistic concurrency: only applies if the caller saw the latest version. */
export async function updateNote(
  db: Db,
  userId: string,
  id: string,
  baseVersion: number,
  payload: NotePayload,
  opts: UpdateOptions = {},
): Promise<UpdateResult> {
  await assertKeyHealthy(db);
  const ctx = { userId, noteId: id };
  const t = now();
  const scope = and(
    eq(notes.id, id),
    eq(notes.userId, userId),
    isNull(notes.deletedAt),
    ...(opts.onlyLockedWriteBy ? [eq(notes.lockedWriteSession, opts.onlyLockedWriteBy)] : []),
  );

  const [current] = await db
    .select({
      version: notes.version,
      saveId: notes.saveId,
      createdAt: notes.createdAt,
      updatedAt: notes.updatedAt,
      size: sql<number>`octet_length(${notes.ciphertext})`.mapWith(Number),
      drawnSize: sql<number>`coalesce(octet_length(${notes.drawingsCiphertext}), 0)`.mapWith(Number),
    })
    .from(notes)
    .where(scope)
    .limit(1);
  if (!current) return { status: "not_found" };
  const conflict = (c: { version: number; saveId: string | null }): UpdateResult => ({ status: "conflict", currentVersion: c.version, ...(c.saveId ? { lastSave: c.saveId } : {}) });
  if (current.version !== baseVersion) return conflict(current);

  const { page, drawings, missing } = separate(payload);
  let columns: DrawingColumns | null; // null = leave the stored drawings exactly as they are
  if (!missing.length) columns = sealDrawings(drawings, ctx);
  else {
    const [row] = await db.select().from(notes).where(and(scope, eq(notes.version, baseVersion))).limit(1);
    if (!row) return { status: "conflict", currentVersion: baseVersion + 1 }; // changed a moment ago
    const before = decryptNote(row.ciphertext, row.keyVersion, ctx).blocks ?? [];
    const onServer = new Map(before.map((b) => [b.id, b.rev]));
    if (missing.some((b) => onServer.get(b.id) !== b.rev)) return { status: "missing_drawings" };
    if (missing.length === page.blocks!.length && before.length === missing.length) columns = null;
    else {
      const stored = openDrawings(row, ctx);
      for (const b of missing) {
        const kept = stored[b.id];
        if (!kept || kept.rev !== b.rev) return { status: "missing_drawings" };
        drawings[b.id] = kept;
      }
      columns = sealDrawings(drawings, ctx);
    }
  }

  const sealed = encryptNote(page, ctx);
  if (opts.keepVersion || (await worthKeeping(db, id, t, current, sealed.ciphertext.length, columns ? (columns.drawingsCiphertext?.length ?? 0) : current.drawnSize))) {
    await keepVersion(db, id, baseVersion, t);
  }

  const [row] = await db
    .update(notes)
    .set({ ...sealed, ...(columns ?? {}), version: sql`${notes.version} + 1`, saveId: opts.saveId ?? null, updatedAt: t })
    .where(and(scope, eq(notes.version, baseVersion)))
    .returning({ version: notes.version, updatedAt: notes.updatedAt });
  if (row) return { status: "updated", version: row.version, updatedAt: row.updatedAt.toISOString() };

  // Another device saved in the moment between looking and writing.
  const [after] = await db.select({ version: notes.version, saveId: notes.saveId }).from(notes).where(scope).limit(1);
  return after ? conflict(after) : { status: "not_found" };
}

// ───────────────────────── earlier versions ─────────────────────────

const QUIET_MS = 5 * MIN_MS;
const LONG_SESSION_MS = 10 * MIN_MS;
const KEEP_VERSIONS = 30;
const KEEP_VERSIONS_WITH_DRAWINGS = 12; // drawings are bigger

/**
 * Pages save themselves every few seconds, so keeping every save would bury the useful ones.
 * The page as it was is kept when: you come back to it after a break, you have been at it for a
 * while, or a save is about to lose a big part of it (select all, one slip of the thumb).
 */
async function worthKeeping(
  db: Db,
  id: string,
  t: Date,
  current: { createdAt: Date; updatedAt: Date; size: number; drawnSize: number },
  nextSize: number,
  nextDrawnSize: number,
): Promise<boolean> {
  const lost = (before: number, after: number) => before - after > 200 && after < before * 0.6;
  if (lost(current.size, nextSize) || lost(current.drawnSize, nextDrawnSize)) return true;
  if (t.getTime() - current.updatedAt.getTime() >= QUIET_MS) return true;
  if (t.getTime() - current.createdAt.getTime() < LONG_SESSION_MS) return false;
  const [last] = await db.select({ keptAt: noteVersions.keptAt }).from(noteVersions).where(eq(noteVersions.noteId, id)).orderBy(desc(noteVersions.version)).limit(1);
  return !last || t.getTime() - last.keptAt.getTime() >= LONG_SESSION_MS;
}

/** Copies the page as it is stored (still encrypted) into the history, and lets the oldest copies go. */
async function keepVersion(db: Db, id: string, version: number, t: Date): Promise<void> {
  await db.execute(sql`
    insert into note_versions (note_id, version, ciphertext, key_version, drawings_ciphertext, drawings_key_version, saved_at, kept_at)
    select id, version, ciphertext, key_version, drawings_ciphertext, drawings_key_version, updated_at, ${t.toISOString()}::timestamptz
    from notes where id = ${id}::uuid and version = ${version}
    on conflict do nothing`);
  await db.execute(sql`
    delete from note_versions where note_id = ${id}::uuid and version not in (
      select version from note_versions where note_id = ${id}::uuid order by version desc
      limit (select case when drawings_ciphertext is null then ${KEEP_VERSIONS}::int else ${KEEP_VERSIONS_WITH_DRAWINGS}::int end from notes where id = ${id}::uuid))`);
}

export interface VersionSummary {
  version: number;
  savedAt: string;
  title: string;
  snippet: string;
  drawings: number;
}

/** The earlier versions of a page, newest first. Null if the page isn't there. */
export async function listVersions(db: Db, userId: string, id: string): Promise<VersionSummary[] | null> {
  if (!(await ownsNote(db, userId, id))) return null;
  const rows = await db
    .select({ version: noteVersions.version, savedAt: noteVersions.savedAt, ciphertext: noteVersions.ciphertext, keyVersion: noteVersions.keyVersion })
    .from(noteVersions)
    .where(eq(noteVersions.noteId, id))
    .orderBy(desc(noteVersions.version));
  return rows.flatMap((r) => {
    try {
      const p = decryptNote(r.ciphertext, r.keyVersion, { userId, noteId: id });
      return [{ version: r.version, savedAt: r.savedAt.toISOString(), title: p.title, snippet: snippet(p, 200), drawings: p.blocks?.length ?? 0 }];
    } catch (e) {
      if (e instanceof DecryptionError) return [];
      throw e;
    }
  });
}

export async function getVersion(db: Db, userId: string, id: string, version: number): Promise<NotePayload | null> {
  if (!(await ownsNote(db, userId, id))) return null;
  const [row] = await db.select().from(noteVersions).where(and(eq(noteVersions.noteId, id), eq(noteVersions.version, version))).limit(1);
  return row ? openPage(row, { userId, noteId: id }) : null;
}

async function ownsNote(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.select({ id: notes.id }).from(notes).where(and(eq(notes.id, id), eq(notes.userId, userId))).limit(1);
  return rows.length > 0;
}

// ───────────────────────── reading ─────────────────────────

type ViewRow = SealedRow & { id: string; version: number; createdAt: Date; updatedAt: Date; deletedAt: Date | null };

function toView(userId: string, row: ViewRow): NoteView {
  const base = {
    id: row.id,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
  try {
    return { ...base, payload: openPage(row, { userId, noteId: row.id }) };
  } catch (e) {
    if (e instanceof DecryptionError) return { ...base, payload: null, error: "undecryptable" };
    throw e;
  }
}

export async function getNote(db: Db, userId: string, id: string): Promise<NoteView | null> {
  const [row] = await db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.userId, userId)))
    .limit(1);
  return row ? toView(userId, row) : null;
}

export interface ListOptions {
  limit?: number;
  cursor?: string | null;
  trashed?: boolean;
  /** Include the contents of drawings (for exports). Lists only carry their tiny pictures. */
  full?: boolean;
}

const LIGHT = {
  id: notes.id,
  ciphertext: notes.ciphertext,
  keyVersion: notes.keyVersion,
  version: notes.version,
  createdAt: notes.createdAt,
  updatedAt: notes.updatedAt,
  deletedAt: notes.deletedAt,
};
const FULL = { ...LIGHT, drawingsCiphertext: notes.drawingsCiphertext, drawingsKeyVersion: notes.drawingsKeyVersion };

/** Newest first, decrypted. `nextCursor` is null on the last page. */
export async function listNotes(db: Db, userId: string, opts: ListOptions = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
  const filters = [eq(notes.userId, userId), opts.trashed ? isNotNull(notes.deletedAt) : isNull(notes.deletedAt)];

  if (opts.cursor) {
    const [iso, id] = opts.cursor.split("|");
    const at = iso ? new Date(iso) : null;
    if (at && !Number.isNaN(at.getTime()) && id && z.uuid().safeParse(id).success) {
      filters.push(sql`(${notes.createdAt}, ${notes.id}) < (${at.toISOString()}::timestamptz, ${id}::uuid)`);
    }
  }

  const rows: ViewRow[] = await db
    .select(opts.full ? FULL : LIGHT)
    .from(notes)
    .where(and(...filters))
    .orderBy(desc(notes.createdAt), desc(notes.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => toView(userId, r)),
    nextCursor: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}

// ───────────────────────── trash ─────────────────────────

export async function softDeleteNote(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(notes)
    .set({ deletedAt: now() })
    .where(and(eq(notes.id, id), eq(notes.userId, userId), isNull(notes.deletedAt)))
    .returning({ id: notes.id });
  return rows.length > 0;
}

export async function restoreNote(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(notes)
    .set({ deletedAt: null })
    .where(and(eq(notes.id, id), eq(notes.userId, userId), isNotNull(notes.deletedAt)))
    .returning({ id: notes.id });
  return rows.length > 0;
}

/** Permanently removes pages (and their earlier versions) that have been in the trash for more than TRASH_DAYS. */
export async function purgeExpiredTrash(db: Db, userId: string): Promise<void> {
  const cutoff = new Date(now().getTime() - TRASH_DAYS * DAY_MS);
  await db.delete(notes).where(and(eq(notes.userId, userId), isNotNull(notes.deletedAt), lt(notes.deletedAt, cutoff)));
}
