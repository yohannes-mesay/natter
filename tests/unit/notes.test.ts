import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { notes, users } from "@/db/schema";
import { buildPayload } from "@/lib/note";
import { hashPassword, hashPin } from "@/server/auth";
import { KeyMismatchError, assertKeyHealthy, writeKeyCheck } from "@/server/keycheck";
import { createNote, getNote, listNotes, purgeExpiredTrash, restoreNote, softDeleteNote, updateNote } from "@/server/notes";
import { resetEnvForTests } from "@/server/env";
import { DAY, b64, fakeClock, freshDb, useTestEnv } from "../helpers";

let db: Db;
let userId: string;
let otherUserId: string;
let clock: ReturnType<typeof fakeClock>;
let KEYS: string;
const SECRET = "ZEBRA-MARKER-the-thing-i-learned-today-91c4";

async function makeUser(name: string) {
  const [u] = await db
    .insert(users)
    .values({ username: name, passwordHash: await hashPassword("password-1234"), pinHash: await hashPin("42"), pinLength: 2 })
    .returning();
  return u!.id;
}

beforeAll(async () => {
  useTestEnv();
  KEYS = process.env.NOTES_KEYS!;
  db = await freshDb();
  await writeKeyCheck(db); // what first-run setup does
});

beforeEach(async () => {
  process.env.NOTES_KEYS = KEYS; // a test below deliberately swaps the key ring
  resetEnvForTests();
  clock?.restore();
  clock = fakeClock();
  await db.delete(notes);
  await db.delete(users);
  userId = await makeUser("owner");
  otherUserId = await makeUser("someone-else");
});

afterAll(() => clock?.restore());

describe("encrypted storage", () => {
  it("never writes the page's words to the database", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload(`Title line\n${SECRET}\n#idea`));
    const raw = await db.execute(sql`select encode(ciphertext, 'escape') as text, encode(ciphertext, 'hex') as hex from notes`);
    const row = (raw as unknown as { rows: { text: string; hex: string }[] }).rows[0]!;
    expect(row.text).not.toContain("ZEBRA");
    expect(row.text).not.toContain("Title line");
    expect(row.hex).not.toContain(Buffer.from(SECRET).toString("hex"));
    // And a dump of every column of every row contains no trace of it either.
    const dump = JSON.stringify((await db.execute(sql`select * from notes`) as unknown as { rows: unknown[] }).rows);
    expect(dump).not.toContain("ZEBRA");
  });

  it("returns the words to its owner", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload(`Title line\n${SECRET}\n#idea`));
    const note = await getNote(db, userId, id);
    expect(note?.payload?.body).toContain(SECRET);
    expect(note?.payload?.tags).toEqual(["idea"]);
  });

  it("does not let one user read another user's page", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload(SECRET));
    expect(await getNote(db, otherUserId, id)).toBeNull();
    expect((await listNotes(db, otherUserId)).items).toHaveLength(0);
  });

  it("reports one corrupted page without breaking the rest of the list", async () => {
    const good = randomUUID();
    const bad = randomUUID();
    await createNote(db, userId, good, buildPayload("fine page"));
    await createNote(db, userId, bad, buildPayload("will be corrupted"));
    const [row] = await db.select().from(notes).where(eq(notes.id, bad));
    const corrupted = Buffer.from(row!.ciphertext);
    corrupted[20] = corrupted[20]! ^ 0xff;
    await db.update(notes).set({ ciphertext: corrupted }).where(eq(notes.id, bad));
    const { items } = await listNotes(db, userId);
    expect(items).toHaveLength(2);
    expect(items.find((n) => n.id === bad)?.error).toBe("undecryptable");
    expect(items.find((n) => n.id === good)?.payload?.body).toBe("fine page");
  });
});

describe("creating pages", () => {
  it("is idempotent: retrying a create never makes a duplicate", async () => {
    const id = randomUUID();
    expect(await createNote(db, userId, id, buildPayload("first"))).toEqual({ status: "created", version: 1 });
    expect(await createNote(db, userId, id, buildPayload("retry with other text"))).toEqual({ status: "exists" });
    expect((await listNotes(db, userId)).items).toHaveLength(1);
    expect((await getNote(db, userId, id))?.payload?.body).toBe("first");
  });

  it("keeps the time a page was written on the device, within sane limits", async () => {
    const id = randomUUID();
    const wroteAt = new Date(clock.time.getTime() - 3 * 60 * 60 * 1000);
    await createNote(db, userId, id, buildPayload("offline page"), { createdAt: wroteAt });
    expect((await getNote(db, userId, id))?.createdAt).toBe(wroteAt.toISOString());

    const future = randomUUID();
    await createNote(db, userId, future, buildPayload("from the future"), { createdAt: new Date(clock.time.getTime() + DAY) });
    expect((await getNote(db, userId, future))?.createdAt).toBe(clock.time.toISOString());
  });
});

describe("editing pages", () => {
  it("bumps the version on each save", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload("v1"));
    const r2 = await updateNote(db, userId, id, 1, buildPayload("v2"));
    expect(r2).toMatchObject({ status: "updated", version: 2 });
    const r3 = await updateNote(db, userId, id, 2, buildPayload("v3"));
    expect(r3).toMatchObject({ status: "updated", version: 3 });
    expect((await getNote(db, userId, id))?.payload?.body).toBe("v3");
  });

  it("refuses to overwrite a newer version, so the other device's words survive", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload("v1"));
    await updateNote(db, userId, id, 1, buildPayload("edited on the phone"));
    const stale = await updateNote(db, userId, id, 1, buildPayload("edited on the laptop"));
    expect(stale).toEqual({ status: "conflict", currentVersion: 2 });
    expect((await getNote(db, userId, id))?.payload?.body).toBe("edited on the phone");
  });

  it("cannot edit a page that doesn't exist or belongs to someone else", async () => {
    const id = randomUUID();
    expect(await updateNote(db, userId, id, 1, buildPayload("x"))).toEqual({ status: "not_found" });
    await createNote(db, userId, id, buildPayload("mine"));
    expect(await updateNote(db, otherUserId, id, 1, buildPayload("hijack"))).toEqual({ status: "not_found" });
  });
});

describe("listing", () => {
  it("is newest first and pages through without gaps or repeats", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();
      ids.push(id);
      clock.advance(60 * 1000);
      await createNote(db, userId, id, buildPayload(`page ${i}`), { createdAt: clock.time });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof listNotes>> = await listNotes(db, userId, { limit: 3, cursor });
      seen.push(...page.items.map((n) => n.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([...ids].reverse());
  });

  it("pages that share one timestamp still page correctly", async () => {
    const same = clock.time;
    for (let i = 0; i < 5; i++) await createNote(db, userId, randomUUID(), buildPayload(`same ${i}`), { createdAt: same });
    const a = await listNotes(db, userId, { limit: 2 });
    const b = await listNotes(db, userId, { limit: 2, cursor: a.nextCursor });
    const c = await listNotes(db, userId, { limit: 2, cursor: b.nextCursor });
    const all = [...a.items, ...b.items, ...c.items].map((n) => n.id);
    expect(new Set(all).size).toBe(5);
    expect(c.nextCursor).toBeNull();
  });
});

describe("trash", () => {
  it("moves pages to the trash, restores them, and purges after 30 days", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, buildPayload("to delete"));
    expect(await softDeleteNote(db, userId, id)).toBe(true);
    expect((await listNotes(db, userId)).items).toHaveLength(0);
    expect((await listNotes(db, userId, { trashed: true })).items).toHaveLength(1);
    expect(await updateNote(db, userId, id, 1, buildPayload("edit trashed"))).toEqual({ status: "not_found" });

    expect(await restoreNote(db, userId, id)).toBe(true);
    expect((await listNotes(db, userId)).items).toHaveLength(1);

    await softDeleteNote(db, userId, id);
    clock.advance(29 * DAY);
    await purgeExpiredTrash(db, userId);
    expect((await listNotes(db, userId, { trashed: true })).items).toHaveLength(1);
    clock.advance(2 * DAY);
    await purgeExpiredTrash(db, userId);
    expect((await listNotes(db, userId, { trashed: true })).items).toHaveLength(0);
  });
});

describe("key check: never write under the wrong key", () => {
  it("allows writing when the canary opens, refuses when it doesn't", async () => {
    // A fresh database object so the "healthy" memo from earlier tests doesn't apply.
    const db2 = await freshDb();
    const [u] = await db2
      .insert(users)
      .values({ username: "u", passwordHash: "x", pinHash: "x", pinLength: 2 })
      .returning();
    await writeKeyCheck(db2);
    await expect(createNote(db2, u!.id, randomUUID(), buildPayload("ok"))).resolves.toMatchObject({ status: "created" });

    // Same database, but the server is now started with a different key ring.
    const db3 = await freshDb();
    const [u3] = await db3.insert(users).values({ username: "u", passwordHash: "x", pinHash: "x", pinLength: 2 }).returning();
    await writeKeyCheck(db3);
    process.env.NOTES_KEYS = JSON.stringify({ "1": b64() });
    resetEnvForTests();
    await expect(assertKeyHealthy(db3)).rejects.toBeInstanceOf(KeyMismatchError);
    await expect(createNote(db3, u3!.id, randomUUID(), buildPayload("must not be written"))).rejects.toBeInstanceOf(KeyMismatchError);
    expect(await db3.select().from(notes)).toHaveLength(0);
  });

  it("refuses when users exist but the canary has disappeared", async () => {
    const db4 = await freshDb();
    const [u] = await db4.insert(users).values({ username: "u", passwordHash: "x", pinHash: "x", pinLength: 2 }).returning();
    await expect(createNote(db4, u!.id, randomUUID(), buildPayload("x"))).rejects.toBeInstanceOf(KeyMismatchError);
  });

  it("is happy on a brand-new, empty database", async () => {
    const db5 = await freshDb();
    await expect(assertKeyHealthy(db5)).resolves.toBeUndefined();
  });
});
