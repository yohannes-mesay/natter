import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Db } from "@/db";
import { meta, notes, noteVersions, sessions, users } from "@/db/schema";
import { POST as exportAll } from "@/app/api/export/route";
import { GET as getNoteRoute, PUT as putNote } from "@/app/api/notes/[id]/route";
import { GET as versionsRoute } from "@/app/api/notes/[id]/versions/route";
import { GET as versionRoute } from "@/app/api/notes/[id]/versions/[version]/route";
import { GET as listRoute } from "@/app/api/notes/route";
import { makeDrawing } from "@/lib/drawing";
import { makeStroke, type InkItem, type Point } from "@/lib/ink";
import { buildPayload, type DrawingBlock, type NotePayload } from "@/lib/note";
import { drawingLine } from "@/lib/page";
import { hashPassword, hashPin } from "@/server/auth";
import { resetEnvForTests } from "@/server/env";
import { writeKeyCheck } from "@/server/keycheck";
import { createNote, getNote, getVersion, importNote, listNotes, listVersions, purgeExpiredTrash, restoreNote, softDeleteNote, updateNote } from "@/server/notes";
import { rotateNotes } from "@/server/rotate";
import { createSession, lockSession } from "@/server/session";
import { DAY, MIN, TEST_ORIGIN, b64, fakeClock, useTestEnv } from "../helpers";

let db: Db;
let userId: string;
let strangerId: string;
let clock: ReturnType<typeof fakeClock>;
let ring: Record<string, string>;
const LABEL = "LABEL-MARKER-77c1";

const squiggle = (n = 40): InkItem => makeStroke(Array.from({ length: n }, (_, i) => [i * 3, Math.sin(i) * 20, 0.5] as Point), { c: 1, w: 4, pen: true });
const boxItem = (text = LABEL): InkItem => ({ t: "b", id: "box1", k: "rect", x: 0, y: 0, w: 160, h: 60, c: 0, s: 2, text });

const page = (body: string, blocks: DrawingBlock[] = []): NotePayload => buildPayload([body, ...blocks.map((b) => drawingLine(b.id))].filter(Boolean).join("\n"), { blocks });
/** What the app sends when the drawings haven't changed. */
const withoutItems = (p: NotePayload): NotePayload => ({ ...p, blocks: p.blocks?.map(({ items: _, ...rest }) => rest) });

beforeAll(async () => {
  useTestEnv();
  ring = JSON.parse(process.env.NOTES_KEYS!);
  db = await getDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await migrate(db as any, { migrationsFolder: "./drizzle" });
});

function setRing(keys: Record<string, string>, active: number) {
  process.env.NOTES_KEYS = JSON.stringify(keys);
  process.env.NOTES_KEY_ACTIVE = String(active);
  resetEnvForTests();
}

beforeEach(async () => {
  clock?.restore();
  clock = fakeClock();
  setRing(ring, 1);
  await db.delete(notes);
  await db.delete(meta);
  await db.delete(users);
  const make = async (username: string) =>
    (await db.insert(users).values({ username, passwordHash: await hashPassword("password-1234"), pinHash: await hashPin("42"), pinLength: 2 }).returning())[0]!.id;
  userId = await make("owner");
  strangerId = await make("stranger");
  await writeKeyCheck(db);
});
afterAll(() => clock?.restore());

const row = async (id: string) => (await db.select().from(notes).where(eq(notes.id, id)))[0]!;
const save = async (id: string, base: number, p: NotePayload, opts = {}) => updateNote(db, userId, id, base, p, opts);

describe("drawings in the database", () => {
  it("come back exactly as drawn, and their words are never readable in the database", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle(), boxItem()]);
    expect(await createNote(db, userId, id, page("A plan", [d]))).toMatchObject({ status: "created" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);

    const dump = JSON.stringify(await db.execute(sql`select encode(ciphertext, 'escape') a, encode(drawings_ciphertext, 'escape') b, encode(drawings_ciphertext, 'base64') c from notes`));
    expect(dump).toContain('"c":"');
    expect(dump).not.toContain(LABEL);
    expect(dump).not.toContain("A plan");
  });

  it("lists carry the tiny picture and the words, but not the drawing itself", async () => {
    const big = makeDrawing("d1", Array.from({ length: 200 }, () => squiggle(60)));
    await createNote(db, userId, randomUUID(), page("Big", [big]));
    const [item] = (await listNotes(db, userId)).items;
    expect(item!.payload!.blocks![0]).toMatchObject({ id: "d1", thumb: big.thumb, text: "" });
    expect(item!.payload!.blocks![0]).not.toHaveProperty("items");
    expect(JSON.stringify(item).length).toBeLessThan(4000);
    expect((await listNotes(db, userId, { full: true })).items[0]!.payload!.blocks![0]!.items).toHaveLength(200);
  });

  it("typing on a page with a drawing doesn't resend or rewrite the drawing", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle()]);
    await createNote(db, userId, id, page("one", [d]));
    const before = (await row(id)).drawingsCiphertext!.toString("hex");
    expect(await save(id, 1, withoutItems(page("one two", [d])))).toMatchObject({ status: "updated", version: 2 });
    expect((await row(id)).drawingsCiphertext!.toString("hex")).toBe(before);
    const back = await getNote(db, userId, id);
    expect(back!.payload!.body).toContain("one two");
    expect(back!.payload!.blocks).toEqual([d]);
  });

  it("one changed drawing among several: only that one has to be sent", async () => {
    const id = randomUUID();
    const a = makeDrawing("aa", [squiggle()]);
    const b = makeDrawing("bb", [boxItem("first")]);
    await createNote(db, userId, id, page("two drawings", [a, b]));
    const b2 = makeDrawing("bb", [boxItem("second")]);
    const { items: _, ...aLight } = a;
    expect(await save(id, 1, page("two drawings", [aLight, b2]))).toMatchObject({ status: "updated" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([a, b2]);
    // Removing one keeps the other whole.
    expect(await save(id, 2, page("one left", [aLight]))).toMatchObject({ status: "updated" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([a]);
  });

  it("never quietly loses a drawing it wasn't given: it asks for it instead", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle()]);
    const newer = makeDrawing("d1", [squiggle(), boxItem()]);
    expect(await createNote(db, userId, id, withoutItems(page("x", [d])))).toEqual({ status: "missing_drawings" });
    await createNote(db, userId, id, page("x", [d]));
    expect(await save(id, 1, withoutItems(page("x", [newer])))).toEqual({ status: "missing_drawings" });
    expect(await save(id, 1, withoutItems(page("x", [d, makeDrawing("d2", [squiggle()])])))).toEqual({ status: "missing_drawings" });
    expect((await row(id)).version).toBe(1); // nothing was written
    expect(await save(id, 1, page("x", [newer]))).toMatchObject({ status: "updated" });
  });

  it("removing the last drawing removes its data", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, page("x", [makeDrawing("d1", [squiggle()])]));
    await save(id, 1, page("x"));
    expect(await row(id)).toMatchObject({ drawingsCiphertext: null, drawingsKeyVersion: null });
  });

  it("a page saved as text only after the key changed still opens its drawing", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle(), boxItem()]);
    await createNote(db, userId, id, page("old key", [d]));
    setRing(ring, 2);
    await save(id, 1, withoutItems(page("new key", [d])));
    expect(await row(id)).toMatchObject({ keyVersion: 2, drawingsKeyVersion: 1 });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);
  });

  it("a drawing's data moved to another page does not open there", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await createNote(db, userId, a, page("a", [makeDrawing("d1", [boxItem()])]));
    await createNote(db, userId, b, page("b", [makeDrawing("d1", [squiggle()])]));
    await db.update(notes).set({ drawingsCiphertext: (await row(a)).drawingsCiphertext }).where(eq(notes.id, b));
    expect(await getNote(db, userId, b)).toMatchObject({ payload: null, error: "undecryptable" });
  });

  it("a backup with a drawing restores in full", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle(), boxItem()]);
    expect(await importNote(db, userId, id, page("from a file", [d]), new Date("2024-02-03"), new Date("2024-02-04"))).toMatchObject({ status: "created" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);
  });
});

describe("earlier versions", () => {
  it("a slip that wipes the page can be undone, even days later", async () => {
    const id = randomUUID();
    const words = `The thing I understood today. ${"It took a long time to see. ".repeat(20)}`;
    await createNote(db, userId, id, page(words));
    clock.advance(20_000);
    await save(id, 1, page("x")); // select all, one letter
    clock.advance(3 * DAY);
    const versions = (await listVersions(db, userId, id))!;
    expect(versions).toHaveLength(1);
    expect(versions[0]!.title).toContain("The thing I understood today");
    expect((await getVersion(db, userId, id, versions[0]!.version))!.body).toBe(words);
  });

  it("losing a drawing keeps it too", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle(90), squiggle(90), boxItem()]);
    await createNote(db, userId, id, page("sketch", [d]));
    await save(id, 1, page("sketch"));
    const [v] = (await listVersions(db, userId, id))!;
    expect(v).toMatchObject({ drawings: 1 });
    expect((await getVersion(db, userId, id, v!.version))!.blocks).toEqual([d]);
  });

  it("ordinary typing doesn't fill the history: one version per sitting", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, page("a"));
    let v = 1;
    const type = async (times: number) => {
      for (let i = 0; i < times; i++) {
        clock.advance(4000);
        expect(await save(id, v, page(`${"word ".repeat(v)}`))).toMatchObject({ status: "updated", version: ++v });
      }
    };
    await type(60); // 4 minutes of writing
    expect(await listVersions(db, userId, id)).toHaveLength(0);
    clock.advance(DAY);
    await type(30); // the next day: yesterday's page is kept, once
    expect(await listVersions(db, userId, id)).toHaveLength(1);
    await type(300); // a 20-minute sitting adds one about every 10 minutes
    const n = (await listVersions(db, userId, id))!.length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(4);
  });

  it("keeps the newest 30, or 12 when the page has drawings", async () => {
    for (const [blocks, limit] of [[[], 30], [[makeDrawing("d1", [squiggle()])], 12]] as [DrawingBlock[], number][]) {
      const id = randomUUID();
      await createNote(db, userId, id, page("v1", blocks));
      for (let v = 1; v <= 40; v++) {
        clock.advance(6 * MIN);
        await save(id, v, page(`v${v + 1}`, blocks));
      }
      const versions = (await listVersions(db, userId, id))!;
      expect(versions).toHaveLength(limit);
      expect(versions[0]!.title).toBe("v40"); // newest first; v41 is the page itself
    }
  });

  it("bringing a version back keeps what was there, so that can be undone as well", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, page("first thoughts"));
    clock.advance(10 * MIN);
    await save(id, 1, page("second thoughts"));
    clock.advance(1000);
    const old = (await getVersion(db, userId, id, 1))!;
    await save(id, 2, old, { keepVersion: true });
    expect((await getNote(db, userId, id))!.payload!.body).toBe("first thoughts");
    expect((await listVersions(db, userId, id))!.map((v) => v.title)).toEqual(["second thoughts", "first thoughts"]);
  });

  it("belongs to its owner only, and goes when the page is gone for good", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, page("mine"));
    clock.advance(10 * MIN);
    await save(id, 1, page("mine, edited"));
    expect(await listVersions(db, strangerId, id)).toBeNull();
    expect(await getVersion(db, strangerId, id, 1)).toBeNull();
    await softDeleteNote(db, userId, id);
    await restoreNote(db, userId, id);
    expect(await listVersions(db, userId, id)).toHaveLength(1);
    await softDeleteNote(db, userId, id);
    clock.advance(31 * DAY);
    await purgeExpiredTrash(db, userId);
    expect(await db.select().from(noteVersions)).toHaveLength(0);
  });
});

describe("changing the key", () => {
  it("moves drawings and earlier versions too, so the old key can really be retired", async () => {
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle(), boxItem()]);
    await createNote(db, userId, id, page("before", [d]));
    clock.advance(10 * MIN);
    await save(id, 1, page("after", [d]));
    setRing(ring, 2);
    await save(id, 2, withoutItems(page("half moved", [d]))); // words already on key 2, drawing still on key 1
    expect(await rotateNotes(db)).toMatchObject({ active: 2, moved: 1, left: 0 });

    setRing({ "2": ring["2"]! }, 2);
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);
    const versions = (await listVersions(db, userId, id))!;
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) expect((await getVersion(db, userId, id, v.version))!.blocks).toEqual([d]);
  });

  it("changes nothing if any earlier version can't be read", async () => {
    const id = randomUUID();
    await createNote(db, userId, id, page("before"));
    clock.advance(10 * MIN);
    await save(id, 1, page("after"));
    await db.update(noteVersions).set({ keyVersion: 7 });
    setRing({ ...ring, "3": b64() }, 3);
    const before = (await row(id)).ciphertext.toString("hex");
    await expect(rotateNotes(db)).rejects.toThrow(/key version 7/i);
    expect((await row(id)).ciphertext.toString("hex")).toBe(before);
  });
});

describe("over HTTP", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function call(token: string, handler: any, method: string, path: string, params?: Record<string, string>, body?: unknown) {
    const req = new Request(`${TEST_ORIGIN}${path}`, { method, headers: { origin: TEST_ORIGIN, cookie: `natter_session=${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const res: Response = await handler(req, params ? { params: Promise.resolve(params) } : undefined);
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* a download */
    }
    return { status: res.status, data, headers: res.headers };
  }
  const signIn = async () => (await createSession(db, userId, "test phone")).token;
  const lockAll = async () => {
    for (const s of await db.select().from(sessions)) await lockSession(db, s.id);
  };

  it("while locked: drawing on a new page works and keeps saving; history and old pages stay closed", async () => {
    const token = await signIn();
    const old = randomUUID();
    await call(token, putNote, "PUT", `/api/notes/${old}`, { id: old }, { baseVersion: 0, payload: page("old", [makeDrawing("d1", [squiggle()])]) });
    await lockAll();

    const id = randomUUID();
    const d = makeDrawing("d9", [squiggle()]);
    expect((await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 0, payload: page("", [d]) })).data).toEqual({ status: "created", version: 1 });
    const d2 = makeDrawing("d9", [squiggle(), boxItem()]);
    expect((await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 1, payload: page("", [d2]) })).data).toMatchObject({ status: "updated", version: 2 });
    expect((await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 2, payload: withoutItems(page("words", [d2])) })).data).toMatchObject({ status: "updated", version: 3 });

    for (const target of [old, id, randomUUID()]) {
      expect((await call(token, versionsRoute, "GET", `/api/notes/${target}/versions`, { id: target })).status).toBe(423);
      expect((await call(token, versionRoute, "GET", `/api/notes/${target}/versions/1`, { id: target, version: "1" })).status).toBe(423);
    }
    // Probing an old page with "you already have this drawing" must not reveal whether it exists.
    const probe = { baseVersion: 1, payload: withoutItems(page("x", [makeDrawing("d1", [squiggle()])])) };
    expect((await call(token, putNote, "PUT", `/api/notes/${old}`, { id: old }, probe)).status).toBe(423);
    const nobody = randomUUID();
    expect((await call(token, putNote, "PUT", `/api/notes/${nobody}`, { id: nobody }, probe)).status).toBe(423);
  });

  it("says exactly when it needs a drawing sent in full", async () => {
    const token = await signIn();
    const id = randomUUID();
    const d = makeDrawing("d1", [squiggle()]);
    const r = await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 0, payload: withoutItems(page("", [d])) });
    expect(r).toMatchObject({ status: 409, data: { error: "drawings_needed" } });
  });

  it("accepts a very full drawing but refuses an absurd one, and refuses anything malformed", async () => {
    const token = await signIn();
    const put = async (payload: unknown) => {
      const id = randomUUID();
      return (await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 0, payload })).status;
    };
    const ok = page("", [makeDrawing("d1", Array.from({ length: 800 }, () => squiggle(80)))]);
    expect(JSON.stringify(ok).length).toBeGreaterThan(200_000);
    expect(await put(ok)).toBe(200);
    expect(await put({ ...page("x"), source: { title: "y".repeat(3_200_000) } })).toBe(413);
    const d = makeDrawing("d1", [squiggle()]);
    for (const bad of [{ ...d, id: "../../etc" }, { ...d, thumb: '"/><script>' }, { ...d, type: "script" }, { ...d, extra: 1 }, { ...d, box: { x: 0 } }, { ...d, items: "no" }]) {
      expect(await put({ ...page("x"), blocks: [bad] }), JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect(await put({ ...page("x"), blocks: [d, d] })).toBe(400);
    expect(await put({ ...page("x"), blocks: Array.from({ length: 41 }, (_, i) => ({ ...d, id: `d${i}` })) })).toBe(400);
  });

  it("pins are part of the encrypted page", async () => {
    const token = await signIn();
    const id = randomUUID();
    await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 0, payload: buildPayload("keep me close", { pinned: true }) });
    expect((await call(token, getNoteRoute, "GET", `/api/notes/${id}`, { id })).data.payload.pinned).toBe(true);
    expect((await call(token, listRoute, "GET", "/api/notes")).data.items[0].payload.pinned).toBe(true);
  });

  it("every export includes the drawings, and typed words can't smuggle code into the readable copy", async () => {
    const token = await signIn();
    const id = randomUUID();
    const body = `<img src=x onerror=alert(1)> my plan\n☐ first step\n☑ done step\n> quoted\nhttps://example.com/a?b=1&c=2`;
    await call(token, putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 0, payload: page(body, [makeDrawing("d1", [squiggle(), boxItem("<script>alert(1)</script>")])]) });

    const json = await call(token, exportAll, "POST", "/api/export", undefined, { password: "password-1234" });
    expect(json.data.notes[0].payload.blocks[0].items).toHaveLength(2);

    const html = await call(token, exportAll, "POST", "/api/export", undefined, { password: "password-1234", format: "html" });
    expect(html.headers.get("content-disposition")).toMatch(/attachment; filename="natter-export-.*\.html"/);
    expect(html.data).toContain("<svg");
    expect(html.data).toContain("&lt;img src=x onerror=alert(1)&gt; my plan");
    expect(html.data).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(html.data).not.toMatch(/<script|<img src=x/);

    const md = await call(token, exportAll, "POST", "/api/export", undefined, { password: "password-1234", format: "md" });
    expect(md.data).toContain("- [ ] first step\n- [x] done step");
    expect(md.data).toContain("](data:image/svg+xml;base64,");
    expect(md.data).not.toContain("![drawing](d1)");
  });
});
