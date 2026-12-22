import { and, eq, ne, or } from "drizzle-orm";
import type { Db } from "@/db";
import { meta, notes, noteVersions } from "@/db/schema";
import { decryptDrawings, decryptNote, encryptDrawings, encryptNote, keyVersionAvailable, sealKeyCheck, verifyKeyCheck, type NoteContext } from "./crypto";
import { getEnv } from "./env";

export interface RotationReport {
  /** The key every page should now be under. */
  active: number;
  moved: number;
  /** Pages edited while we worked; they were already saved under the active key. */
  skipped: number;
  /** Pages (or earlier versions of them) still under an older key. 0 means the old key can be retired. */
  left: number;
}

interface Sealed {
  ciphertext: Buffer;
  keyVersion: number;
  drawingsCiphertext: Buffer | null;
  drawingsKeyVersion: number | null;
}

/** Opens the words and the drawings of a row and seals both under the active key. Throws if either can't be read. */
function reseal(row: Sealed, ctx: NoteContext): Sealed {
  const words = encryptNote(decryptNote(row.ciphertext, row.keyVersion, ctx), ctx);
  if (!row.drawingsCiphertext || row.drawingsKeyVersion === null) return { ...words, drawingsCiphertext: null, drawingsKeyVersion: null };
  const drawn = encryptDrawings(decryptDrawings(row.drawingsCiphertext, row.drawingsKeyVersion, ctx), ctx);
  return { ...words, drawingsCiphertext: drawn.ciphertext, drawingsKeyVersion: drawn.keyVersion };
}

/**
 * Re-encrypts every page (trash, drawings and earlier versions included) that is still under an older key.
 *
 * Safety first:
 *  1. It refuses to start unless the keys it has can open the database's own key check.
 *  2. It proves every old page can be decrypted BEFORE changing any of them, so a missing old key
 *     changes nothing at all.
 *  3. Each page is rewritten only if nobody changed it in the meantime; its version number is kept,
 *     so open phones don't see a conflict.
 *  4. Running it again is harmless.
 */
export async function rotateNotes(db: Db): Promise<RotationReport> {
  const active = getEnv().NOTES_KEY_ACTIVE;

  const [canary] = await db.select().from(meta).where(eq(meta.key, "key_check"));
  if (canary) {
    if (!keyVersionAvailable(canary.keyVersion)) {
      throw new Error(
        `Key version ${canary.keyVersion} is missing from NOTES_KEYS. Keep the old key there until rotation has finished. Nothing was changed.`,
      );
    }
    if (!verifyKeyCheck(canary.value, canary.keyVersion)) {
      throw new Error("NOTES_KEYS can't open this database's key check, so these aren't the keys it was written with. Nothing was changed.");
    }
  }

  const oldNotes = or(ne(notes.keyVersion, active), ne(notes.drawingsKeyVersion, active));
  const oldVersions = or(ne(noteVersions.keyVersion, active), ne(noteVersions.drawingsKeyVersion, active));

  const old = await db.select().from(notes).where(oldNotes);
  const history = await db
    .select({ row: noteVersions, userId: notes.userId })
    .from(noteVersions)
    .innerJoin(notes, eq(notes.id, noteVersions.noteId))
    .where(oldVersions);

  // Pass 1: prove everything is readable. (Throws, with nothing changed, if an old key is missing.)
  for (const row of old) reseal(row, { userId: row.userId, noteId: row.id });
  for (const h of history) reseal(h.row, { userId: h.userId, noteId: h.row.noteId });

  // Pass 2: rewrite.
  let moved = 0;
  let skipped = 0;
  for (const row of old) {
    const changed = await db
      .update(notes)
      .set(reseal(row, { userId: row.userId, noteId: row.id }))
      .where(and(eq(notes.id, row.id), eq(notes.version, row.version)))
      .returning({ id: notes.id });
    if (changed.length) moved++;
    else skipped++;
  }
  for (const h of history) {
    await db
      .update(noteVersions)
      .set(reseal(h.row, { userId: h.userId, noteId: h.row.noteId }))
      .where(and(eq(noteVersions.noteId, h.row.noteId), eq(noteVersions.version, h.row.version)));
  }

  const left =
    (await db.select({ id: notes.id }).from(notes).where(oldNotes)).length +
    (await db.select({ id: noteVersions.noteId }).from(noteVersions).where(oldVersions)).length;

  // Once nothing depends on an older key, the key check moves to the active key too.
  if (left === 0 && canary && canary.keyVersion !== active) {
    const { value, keyVersion } = sealKeyCheck();
    await db.update(meta).set({ value, keyVersion }).where(eq(meta.key, "key_check"));
  }

  return { active, moved, skipped, left };
}
