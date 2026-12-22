import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { meta, notes, users } from "@/db/schema";
import { buildPayload } from "@/lib/note";
import { hashPassword, hashPin } from "@/server/auth";
import { decryptNote, sealKeyCheck, verifyKeyCheck } from "@/server/crypto";
import { resetEnvForTests } from "@/server/env";
import { writeKeyCheck } from "@/server/keycheck";
import { createNote, getNote, softDeleteNote } from "@/server/notes";
import { rotateNotes } from "@/server/rotate";
import { b64, fakeClock, freshDb, useTestEnv } from "../helpers";

let db: Db;
let userId: string;
let clock: ReturnType<typeof fakeClock>;
let ring: Record<string, string>;
const SECRET = "ROTATE-MARKER-4f2a";

function setRing(keys: Record<string, string>, active: number) {
  process.env.NOTES_KEYS = JSON.stringify(keys);
  process.env.NOTES_KEY_ACTIVE = String(active);
  resetEnvForTests();
}

beforeAll(async () => {
  useTestEnv();
  ring = JSON.parse(process.env.NOTES_KEYS!);
  db = await freshDb();
});

beforeEach(async () => {
  clock?.restore();
  clock = fakeClock();
  setRing(ring, 1);
  await db.delete(notes);
  await db.delete(meta);
  await db.delete(users);
  const [u] = await db
    .insert(users)
    .values({ username: "owner", passwordHash: await hashPassword("password-1234"), pinHash: await hashPin("42"), pinLength: 2 })
    .returning();
  userId = u!.id;
  await writeKeyCheck(db); // sealed under key 1, as first-run setup would
});

afterAll(() => clock?.restore());

async function threePages() {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of ids.entries()) await createNote(db, userId, id, buildPayload(`Page ${i} ${SECRET}`));
  await softDeleteNote(db, userId, ids[2]!); // one is in the trash
  return ids;
}

describe("key rotation", () => {
  it("moves every page, the trashed one too, so the old key is no longer needed", async () => {
    const ids = await threePages();
    expect((await db.select().from(notes)).every((n) => n.keyVersion === 1)).toBe(true);

    setRing(ring, 2);
    const report = await rotateNotes(db);
    expect(report).toEqual({ active: 2, moved: 3, skipped: 0, left: 0 });
    expect((await db.select().from(notes)).every((n) => n.keyVersion === 2)).toBe(true);

    // Retire key 1: everything still opens with key 2 alone, including the key check.
    setRing({ "2": ring["2"]! }, 2);
    for (const id of ids.slice(0, 2)) expect((await getNote(db, userId, id))?.payload?.body).toContain(SECRET);
    const [trashed] = await db.select().from(notes).where(eq(notes.id, ids[2]!));
    expect(decryptNote(trashed!.ciphertext, trashed!.keyVersion, { userId, noteId: ids[2]! }).body).toContain(SECRET);
    const [canary] = await db.select().from(meta).where(eq(meta.key, "key_check"));
    expect(canary!.keyVersion).toBe(2);
    expect(verifyKeyCheck(canary!.value, canary!.keyVersion)).toBe(true);
  });

  it("keeps each page's version and dates, so open phones see no conflict", async () => {
    const [id] = await threePages();
    const [before] = await db.select().from(notes).where(eq(notes.id, id!));
    setRing(ring, 2);
    await rotateNotes(db);
    const [after] = await db.select().from(notes).where(eq(notes.id, id!));
    expect(after!.version).toBe(before!.version);
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
    expect(after!.ciphertext.equals(before!.ciphertext)).toBe(false); // really re-sealed
  });

  it("is harmless to run twice", async () => {
    await threePages();
    setRing(ring, 2);
    await rotateNotes(db);
    expect(await rotateNotes(db)).toEqual({ active: 2, moved: 0, skipped: 0, left: 0 });
  });

  const snapshot = async () =>
    (await db.select().from(notes)).map((n) => [n.id, n.keyVersion, n.ciphertext.toString("hex")]).sort();

  it("says plainly that the old key is missing, and changes nothing", async () => {
    await threePages();
    const before = await snapshot();
    setRing({ "2": ring["2"]! }, 2); // key 1 forgotten
    await expect(rotateNotes(db)).rejects.toThrow(/key version 1 is missing from NOTES_KEYS/i);
    expect(await snapshot()).toEqual(before);
  });

  it("changes nothing if a page's key is missing even though the key check opens", async () => {
    await threePages();
    // Make the key check come from key 2 (as if half-finished), then forget key 1 while pages still need it.
    setRing(ring, 2);
    const { value, keyVersion } = sealKeyCheck();
    await db.update(meta).set({ value, keyVersion }).where(eq(meta.key, "key_check"));
    const before = await snapshot();
    setRing({ "2": ring["2"]! }, 2);
    await expect(rotateNotes(db)).rejects.toThrow(/key version 1 is not in NOTES_KEYS/i);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses keys that can't open the database's key check, and changes nothing", async () => {
    await threePages();
    const before = (await db.select().from(notes)).map((n) => n.ciphertext.toString("hex")).sort();
    setRing({ "1": b64(), "2": ring["2"]! }, 2); // a key 1 that is not the real key 1
    await expect(rotateNotes(db)).rejects.toThrow(/key check/i);
    expect((await db.select().from(notes)).map((n) => n.ciphertext.toString("hex")).sort()).toEqual(before);
  });

  it("does nothing on an empty notebook", async () => {
    setRing(ring, 2);
    expect(await rotateNotes(db)).toEqual({ active: 2, moved: 0, skipped: 0, left: 0 });
  });
});
