import { randomUUID } from "node:crypto";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, type Db } from "@/db";
import { meta, notes, sessions, users } from "@/db/schema";
import { GET as getNoteRoute, PUT as putNote } from "@/app/api/notes/[id]/route";
import { makeDrawing } from "@/lib/drawing";
import { makeStroke, type Point } from "@/lib/ink";
import { buildPayload, type DrawingBlock, type NotePayload } from "@/lib/note";
import { drawingLine } from "@/lib/page";
import { hashPassword, hashPin } from "@/server/auth";
import { writeKeyCheck } from "@/server/keycheck";
import { getNote, listNotes } from "@/server/notes";
import { createSession, lockSession, openLock } from "@/server/session";
import { TEST_ORIGIN, useTestEnv } from "../helpers";

/**
 * The browser's sync code talking to the real server code, over a connection that can drop the
 * request, drop the reply, or be cut entirely.
 */
type Weather = "good" | "no signal" | "reply lost";
let db: Db;
let userId: string;
let weather: Weather;
let sent: { bytes: number; payload: NotePayload }[];

async function device(name: string) {
  const { token, session } = await (async () => {
    const r = await createSession(db, userId, name);
    const all = await db.select().from(sessions);
    return { token: r.token, session: all[all.length - 1]! };
  })();
  vi.resetModules(); // a separate device has its own outbox and its own memory
  const sync = await import("@/client/notes-sync");
  const net = async (path: string, init: RequestInit = {}) => {
    if (weather === "no signal") throw new TypeError("Failed to fetch");
    const id = path.split("/")[3]!;
    const req = new Request(`${TEST_ORIGIN}${path}`, { method: init.method, body: init.body, headers: { ...(init.headers as Record<string, string>), origin: TEST_ORIGIN, cookie: `natter_session=${token}` } });
    if (init.method === "PUT") sent.push({ bytes: String(init.body).length, payload: JSON.parse(String(init.body)).payload });
    const handler = (init.method === "PUT" ? putNote : getNoteRoute) as unknown as (r: Request, c: unknown) => Promise<Response>;
    const res = await handler(req, { params: Promise.resolve({ id }) });
    if (weather === "reply lost") throw new TypeError("network changed");
    return res;
  };
  return {
    sync,
    sessionId: session.id,
    /** Runs with this device's network. */
    async do<T>(fn: (s: typeof sync) => Promise<T>): Promise<T> {
      vi.stubGlobal("fetch", net);
      return fn(sync);
    },
  };
}

beforeAll(async () => {
  useTestEnv();
  db = await getDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await migrate(db as any, { migrationsFolder: "./drizzle" });
});
beforeEach(async () => {
  await db.delete(notes);
  await db.delete(meta);
  await db.delete(users);
  const [u] = await db.insert(users).values({ username: "owner", passwordHash: await hashPassword("password-1234"), pinHash: await hashPin("42"), pinLength: 2 }).returning();
  userId = u!.id;
  await writeKeyCheck(db);
  weather = "good";
  sent = [];
});
afterAll(() => vi.unstubAllGlobals());

const input = (id: string, payload: NotePayload | string, baseVersion = 0) => ({ id, baseVersion, payload: typeof payload === "string" ? buildPayload(payload) : payload, createdAt: new Date().toISOString() });
const bodies = async () => (await listNotes(db, userId)).items.map((n) => n.payload!.body);
const squiggle = (seed = 0): DrawingBlock => makeDrawing(`d${seed}`, Array.from({ length: 30 }, (_, j) => makeStroke(Array.from({ length: 40 }, (_, i) => [i * 4, Math.sin(i + seed + j) * 30, 0.5] as Point), { c: 0, w: 4, pen: true })));
const page = (text: string, ...blocks: DrawingBlock[]) => buildPayload([text, ...blocks.map((b) => drawingLine(b.id))].join("\n"), { blocks });

describe("a bad connection", () => {
  it("a lost reply is not mistaken for another device: no copies, newest words win", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    weather = "reply lost";
    expect(await phone.do((s) => s.saveNote(input(id, "one")))).toEqual({ status: "queued", reason: "offline" });
    expect(await phone.do((s) => s.saveNote(input(id, "one two")))).toEqual({ status: "queued", reason: "offline" });
    weather = "good";
    expect(await phone.do((s) => s.saveNote(input(id, "one two three")))).toMatchObject({ status: "saved" });
    expect(await bodies()).toEqual(["one two three"]);
  });

  it("the same while editing an older page, several lost replies in a row", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    await phone.do((s) => s.saveNote(input(id, "start")));
    for (const text of ["start a", "start a b", "start a b c"]) {
      weather = "reply lost";
      await phone.do((s) => s.saveNote(input(id, text, 1)));
    }
    weather = "good";
    expect(await phone.do((s) => s.drainOutbox())).toBe(0);
    expect(await bodies()).toEqual(["start a b c"]);
  });

  it("switching apps mid-sentence: the goodbye save arrives, and typing on afterwards makes no copy", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    await phone.do((s) => s.saveNote(input(id, "Dear diary")));
    await phone.do((s) => s.sendBeforeLeaving(input(id, "Dear diary, today", 1)));
    await vi.waitFor(async () => expect(await bodies()).toEqual(["Dear diary, today"]));
    // Back in the app, typing on before anything else happened.
    expect(await phone.do((s) => s.saveNote(input(id, "Dear diary, today I", 1)))).toMatchObject({ status: "saved", version: 3 });
    expect(await bodies()).toEqual(["Dear diary, today I"]);
  });

  it("the same while LOCKED: what you type after coming back still reaches the server", async () => {
    const phone = await device("phone");
    await lockSession(db, phone.sessionId);
    const id = randomUUID();
    expect(await phone.do((s) => s.saveNote(input(id, "quick thought")))).toMatchObject({ status: "saved" });
    await phone.do((s) => s.sendBeforeLeaving(input(id, "quick thought, more", 1)));
    await vi.waitFor(async () => expect(await bodies()).toEqual(["quick thought, more"]));
    expect(await phone.do((s) => s.saveNote(input(id, "quick thought, more and more", 1)))).toMatchObject({ status: "saved", version: 3 });
    expect(await bodies()).toEqual(["quick thought, more and more"]);
  });

  it("written with no signal at all, sent once when it returns", async () => {
    const phone = await device("phone");
    weather = "no signal";
    const id = randomUUID();
    expect(await phone.do((s) => s.saveNote(input(id, "on the train")))).toEqual({ status: "queued", reason: "offline" });
    await phone.do((s) => s.saveNote(input(id, "on the train, longer")));
    expect(await bodies()).toEqual([]);
    weather = "good";
    expect(await phone.do((s) => s.drainOutbox())).toBe(0);
    expect(await phone.do((s) => s.drainOutbox())).toBe(0);
    expect(await bodies()).toEqual(["on the train, longer"]);
  });
});

describe("the 20-minute lock", () => {
  it("saves, retries and the goodbye save never keep it open; only the person does", async () => {
    const phone = await device("phone");
    const until = new Date(Date.now() + 60_000);
    await db.update(sessions).set({ unlockedUntil: until }).where(eq(sessions.id, phone.sessionId));
    const lockAt = async () => (await db.select().from(sessions).where(eq(sessions.id, phone.sessionId)))[0]!.unlockedUntil.getTime();

    const id = randomUUID();
    expect(await phone.do((s) => s.saveNote(input(id, "words")))).toMatchObject({ status: "saved" });
    // A page that can't be sent stays in the queue and is retried by itself, again and again.
    weather = "reply lost";
    await phone.do((s) => s.saveNote(input(id, "words and more", 1)));
    weather = "good";
    await phone.do((s) => s.drainOutbox());
    await phone.do((s) => s.drainOutbox());
    await phone.do((s) => s.sendBeforeLeaving(input(id, "words and more, then hidden", 1)));
    await new Promise((r) => setTimeout(r, 50));

    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(await lockAt()).toBe(until.getTime());
  });
});

describe("two devices", () => {
  it("a real conflict keeps both versions", async () => {
    const phone = await device("phone");
    const laptop = await device("laptop");
    const id = randomUUID();
    await phone.do((s) => s.saveNote(input(id, "shared page")));
    const onLaptop = (await getNote(db, userId, id))!;
    laptop.sync.rememberNote(onLaptop);
    await phone.do((s) => s.saveNote(input(id, "shared page, phone words", 1)));
    const r = await laptop.do((s) => s.saveNote(input(id, "shared page, laptop words", 1)));
    expect(r).toMatchObject({ status: "copied" });
    expect((await bodies()).sort()).toEqual(["shared page, laptop words", "shared page, phone words"]);
  });

  it("a conflict over a drawing keeps both drawings, complete", async () => {
    const phone = await device("phone");
    const laptop = await device("laptop");
    const id = randomUUID();
    const first = squiggle(1);
    await phone.do((s) => s.saveNote(input(id, page("sketch", first))));
    laptop.sync.rememberNote((await getNote(db, userId, id))!);
    const mine = makeDrawing("d1", [...first.items!, ...squiggle(2).items!]);
    await phone.do((s) => s.saveNote(input(id, page("sketch", mine), 1)));
    const theirs = makeDrawing("d1", squiggle(3).items!);
    const r = await laptop.do((s) => s.saveNote(input(id, page("sketch", theirs), 1)));
    expect(r.status).toBe("copied");
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([mine]);
    expect((await getNote(db, userId, (r as { newId: string }).newId))!.payload!.blocks).toEqual([theirs]);
  });
});

describe("drawings on a phone connection", () => {
  it("typing next to a big drawing sends only the words", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    const d = squiggle();
    await phone.do((s) => s.saveNote(input(id, page("a", d))));
    await phone.do((s) => s.saveNote(input(id, page("ab", d), 1)));
    expect(sent[0]!.bytes).toBeGreaterThan(4000);
    expect(sent[1]!.bytes).toBeLessThan(sent[0]!.bytes / 2);
    expect(sent[1]!.payload.blocks![0]).not.toHaveProperty("items");
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);
  });

  it("a reply lost while saving a drawing still ends with the full drawing on the server", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    const [a, b] = [squiggle(1), squiggle(2)];
    await phone.do((s) => s.saveNote(input(id, page("x", a))));
    weather = "reply lost";
    await phone.do((s) => s.saveNote(input(id, page("x", a, b), 1)));
    weather = "good";
    expect(await phone.do((s) => s.saveNote(input(id, page("x y", a, b), 1)))).toMatchObject({ status: "saved" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([a, b]);
    expect(await bodies()).toHaveLength(1);
  });

  it("if the server turns out not to have a drawing, it is sent again in full", async () => {
    const phone = await device("phone");
    const id = randomUUID();
    const d = squiggle();
    await phone.do((s) => s.saveNote(input(id, "no drawing yet")));
    phone.sync.rememberNote({ id, version: 1, payload: page("x", d) }); // wrong belief
    expect(await phone.do((s) => s.saveNote(input(id, page("x", d), 1)))).toMatchObject({ status: "saved" });
    expect((await getNote(db, userId, id))!.payload!.blocks).toEqual([d]);
    expect(sent).toHaveLength(3); // words, then the refused one, then in full
  });

  it("unlocking after a locked drawing session leaves nothing behind", async () => {
    const phone = await device("phone");
    await lockSession(db, phone.sessionId);
    const id = randomUUID();
    const d = squiggle();
    await phone.do((s) => s.saveNote(input(id, page("", d))));
    weather = "no signal";
    await phone.do((s) => s.saveNote(input(id, page("and words", d), 1)));
    weather = "good";
    await openLock(db, phone.sessionId);
    expect(await phone.do((s) => s.drainOutbox())).toBe(0);
    expect((await getNote(db, userId, id))!.payload).toMatchObject({ body: "and words\n![drawing](d0)", blocks: [d] });
  });
});
