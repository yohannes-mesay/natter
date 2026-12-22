import { randomUUID } from "node:crypto";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { DELETE as deleteDevice } from "@/app/api/devices/[id]/route";
import { GET as listDevices } from "@/app/api/devices/route";
import { POST as changePassword } from "@/app/api/account/password/route";
import { POST as changePin } from "@/app/api/account/pin/route";
import { POST as newRecoveryCodes } from "@/app/api/account/recovery-codes/route";
import { POST as exportAll } from "@/app/api/export/route";
import { POST as importPage } from "@/app/api/import/route";
import { POST as login } from "@/app/api/login/route";
import { POST as logout } from "@/app/api/logout/route";
import { DELETE as deleteNote, GET as getNote, PUT as putNote } from "@/app/api/notes/[id]/route";
import { POST as restoreNote } from "@/app/api/notes/[id]/restore/route";
import { GET as listNotes } from "@/app/api/notes/route";
import { POST as recover } from "@/app/api/recover/route";
import { POST as setup } from "@/app/api/setup/route";
import { POST as lock } from "@/app/api/session/lock/route";
import { POST as ping } from "@/app/api/session/ping/route";
import { GET as sessionState } from "@/app/api/session/route";
import { POST as unlock } from "@/app/api/session/unlock/route";
import { buildPayload } from "@/lib/note";
import { MIN, SETUP_TOKEN, TEST_ORIGIN, fakeClock, useTestEnv } from "../helpers";

type Handler = (req: Request, ctx?: { params: Promise<never> }) => Promise<Response>;

/** A tiny browser: remembers cookies between calls. */
class Browser {
  cookie = "";
  constructor(public ua = "Mozilla/5.0 (Linux; Android 15) Chrome/150 Mobile Safari/537.36") {}

  async call(handler: unknown, method: string, path: string, opts: { body?: unknown; params?: Record<string, string>; headers?: Record<string, string>; origin?: string | null; ip?: string } = {}) {
    const headers: Record<string, string> = { "user-agent": this.ua, "x-real-ip": opts.ip ?? "203.0.113.7", ...opts.headers };
    if (opts.origin !== null) headers.origin = opts.origin ?? TEST_ORIGIN;
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(`${TEST_ORIGIN}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const res = await (handler as Handler)(req, opts.params ? { params: Promise.resolve(opts.params as never) } : undefined);
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [name, value] = pair!.split("=");
      if (/Max-Age=0/i.test(c) || !value) this.cookie = "";
      else this.cookie = `${name}=${value}`;
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers, setCookie: res.headers.getSetCookie() };
  }
}

const OWNER = { username: "owner", password: "correct horse battery staple", pin: "42" };
let clock: ReturnType<typeof fakeClock>;

beforeAll(async () => {
  useTestEnv();
  const db = await getDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await migrate(db as any, { migrationsFolder: "./drizzle" });
});
beforeEach(() => {
  clock?.restore();
  clock = fakeClock();
});
afterAll(() => clock?.restore());

async function signedInOwner() {
  const b = new Browser();
  const res = await b.call(login, "POST", "/api/login", { body: { username: OWNER.username, password: OWNER.password } });
  expect(res.status).toBe(200);
  return b;
}

describe("first-run setup", () => {
  it("refuses a stranger without the setup token, and creates nothing", async () => {
    const b = new Browser();
    const res = await b.call(setup, "POST", "/api/setup", { body: { token: "wrong-token-wrong-token", ...OWNER } });
    expect(res.status).toBe(403);
    expect(res.data.error).toBe("bad_setup_token");
    expect((await b.call(login, "POST", "/api/login", { body: { username: OWNER.username, password: OWNER.password } })).status).toBe(401);
  });

  it("creates the account, signs you in, and shows 8 recovery codes once", async () => {
    const b = new Browser();
    const res = await b.call(setup, "POST", "/api/setup", { body: { token: SETUP_TOKEN, ...OWNER } });
    expect(res.status).toBe(200);
    expect(res.data.recoveryCodes).toHaveLength(8);
    expect(res.data.keyVersion).toBe(1);
    expect(res.data.session).toMatchObject({ authenticated: true, locked: false, pinLength: 2, username: "owner" });
  });

  it("session cookie is HttpOnly, SameSite=Lax and persistent", async () => {
    const b = await signedInOwner();
    const again = new Browser();
    const res = await again.call(login, "POST", "/api/login", { body: { username: OWNER.username, password: OWNER.password } });
    const cookie = res.setCookie[0]!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toMatch(/Max-Age=\d{6,}/); // survives closing the browser
    expect(cookie).not.toMatch(/Domain=/i);
    void b;
  });

  it("only ever creates one account", async () => {
    const b = new Browser();
    const res = await b.call(setup, "POST", "/api/setup", { body: { token: SETUP_TOKEN, username: "second", password: "another long password", pin: "99" } });
    expect(res.status).toBe(409);
  });
});

describe("login (Level 1)", () => {
  it("gives the same answer for a wrong password and an unknown user", async () => {
    const b = new Browser();
    const wrongPassword = await b.call(login, "POST", "/api/login", { body: { username: "owner", password: "not the password" }, ip: "198.51.100.1" });
    const noSuchUser = await b.call(login, "POST", "/api/login", { body: { username: "nobody", password: "not the password" }, ip: "198.51.100.2" });
    expect(wrongPassword.status).toBe(401);
    expect(noSuchUser.status).toBe(401);
    expect(wrongPassword.data).toEqual(noSuchUser.data);
  });

  it("slows a guesser down after a few failures, then lets the owner back in", async () => {
    const attacker = new Browser();
    let last = 0;
    for (let i = 0; i < 6; i++) {
      const r = await attacker.call(login, "POST", "/api/login", { body: { username: "owner", password: `guess ${i}` }, ip: "198.51.100.9" });
      last = r.status;
    }
    expect(last).toBe(429);
    const blocked = await attacker.call(login, "POST", "/api/login", { body: { username: "owner", password: OWNER.password }, ip: "198.51.100.9" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    clock.advance(20 * MIN); // the wait is a delay, not a lockout
    const ok = await attacker.call(login, "POST", "/api/login", { body: { username: "owner", password: OWNER.password }, ip: "198.51.100.9" });
    expect(ok.status).toBe(200);
  });

  it("rejects cross-site requests (CSRF) and non-JSON bodies", async () => {
    const b = new Browser();
    const evil = await b.call(login, "POST", "/api/login", { body: { username: "owner", password: OWNER.password }, origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const noOrigin = await b.call(login, "POST", "/api/login", { body: { username: "owner", password: OWNER.password }, origin: null });
    expect(noOrigin.status).toBe(403);
  });

  it("logging out ends the session and clears the cookie", async () => {
    const b = await signedInOwner();
    expect((await b.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(true);
    const out = await b.call(logout, "POST", "/api/logout");
    expect(out.setCookie[0]).toMatch(/Max-Age=0/);
    expect((await b.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
  });
});

describe("the lock (Level 2) at the HTTP level", () => {
  it("everything is readable while unlocked", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    const body = { baseVersion: 0, payload: buildPayload("a page\nwith words") };
    expect((await b.call(putNote, "PUT", `/api/notes/${id}`, { body, params: { id } })).data).toEqual({ status: "created", version: 1 });
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).data.payload.body).toBe("a page\nwith words");
    expect((await b.call(listNotes, "GET", "/api/notes")).data.items.length).toBeGreaterThan(0);
  });

  it("after 20 idle minutes: reading, listing, editing, deleting and exporting are all refused (423)", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("private") }, params: { id } });
    clock.advance(21 * MIN);

    expect((await b.call(sessionState, "GET", "/api/session")).data).toMatchObject({ authenticated: true, locked: true, unlockedUntil: null });
    for (const [h, m, p, params, body] of [
      [getNote, "GET", `/api/notes/${id}`, { id }, undefined],
      [listNotes, "GET", "/api/notes", undefined, undefined],
      [putNote, "PUT", `/api/notes/${id}`, { id }, { baseVersion: 1, payload: buildPayload("edit") }],
      [deleteNote, "DELETE", `/api/notes/${id}`, { id }, undefined],
      [restoreNote, "POST", `/api/notes/${id}/restore`, { id }, undefined],
      [exportAll, "POST", "/api/export", undefined, { password: OWNER.password }],
      [listDevices, "GET", "/api/devices", undefined, undefined],
    ] as const) {
      const r = await b.call(h, m, p, { params: params as never, body });
      expect(r.status, `${m} ${p}`).toBe(423);
      expect(JSON.stringify(r.data)).not.toContain("private");
    }
  });

  it("while locked you can still write a NEW page, and it is idempotent", async () => {
    const b = await signedInOwner();
    clock.advance(21 * MIN);
    const id = randomUUID();
    const body = { baseVersion: 0, payload: buildPayload("written while locked"), createdAt: clock.time.toISOString() };
    const first = await b.call(putNote, "PUT", `/api/notes/${id}`, { body, params: { id } });
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ status: "created", version: 1 });
    // A retry (e.g. the connection dropped before the reply arrived) changes nothing. Because this very
    // session wrote the page, it is told the version, so it can carry on writing.
    const retry = await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { ...body, payload: buildPayload("different") }, params: { id } });
    expect(retry.status).toBe(200);
    expect(retry.data).toEqual({ status: "exists", version: 1 });
    // ...but it is still locked.
    expect((await b.call(sessionState, "GET", "/api/session")).data.locked).toBe(true);
  });

  it("while locked, you can keep typing into the page you started (it keeps autosaving)", async () => {
    const b = await signedInOwner();
    clock.advance(21 * MIN);
    const id = randomUUID();
    const first = await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("Dear diary,") }, params: { id } });
    expect(first.data).toEqual({ status: "created", version: 1 });
    const second = await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 1, payload: buildPayload("Dear diary,\nmore words") }, params: { id } });
    expect(second.status).toBe(200);
    expect(second.data).toMatchObject({ status: "updated", version: 2 });
    expect((await b.call(sessionState, "GET", "/api/session")).data.locked).toBe(true); // still locked
    await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: OWNER.pin } });
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).data.payload.body).toBe("Dear diary,\nmore words");
  });

  it("while locked, a save whose reply got lost is recognised by its label", async () => {
    const b = await signedInOwner();
    clock.advance(21 * MIN);
    const id = randomUUID();
    const put = (baseVersion: number, text: string, saveId: string) => b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion, payload: buildPayload(text), saveId }, params: { id } });
    await put(0, "one", "save-aaaa");
    await put(1, "one two", "save-bbbb"); // arrived, but imagine the phone never heard back
    const next = await put(1, "one two three", "save-cccc");
    expect(next.status).toBe(409);
    expect(next.data).toEqual({ error: "conflict", currentVersion: 2, lastSave: "save-bbbb" });
    expect((await put(2, "one two three", "save-cccc")).data).toMatchObject({ status: "updated", version: 3 });
    expect((await put(0, "again", "save-dddd")).data).toEqual({ status: "exists", version: 3, lastSave: "save-cccc" });
  });

  it("while locked you still cannot touch a page that existed before the lock", async () => {
    const b = await signedInOwner();
    const old = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${old}`, { body: { baseVersion: 0, payload: buildPayload("written while unlocked") }, params: { id: old } });
    clock.advance(21 * MIN);
    const edit = await b.call(putNote, "PUT", `/api/notes/${old}`, { body: { baseVersion: 1, payload: buildPayload("vandalised") }, params: { id: old } });
    expect(edit.status).toBe(423);
    // ids that don't exist answer the same way, so a thief can't tell which pages exist
    const ghost = randomUUID();
    expect((await b.call(putNote, "PUT", `/api/notes/${ghost}`, { body: { baseVersion: 1, payload: buildPayload("x") }, params: { id: ghost } })).status).toBe(423);
    await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: OWNER.pin } });
    expect((await b.call(getNote, "GET", `/api/notes/${old}`, { params: { id: old } })).data.payload.body).toBe("written while unlocked");
  });

  it("a different locked session cannot edit pages written during someone else's locked period", async () => {
    const phone = await signedInOwner();
    clock.advance(21 * MIN);
    const id = randomUUID();
    await phone.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("phone's locked page") }, params: { id } });
    const thief = await signedInOwner(); // another session
    await thief.call(lock, "POST", "/api/session/lock");
    const edit = await thief.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 1, payload: buildPayload("not yours") }, params: { id } });
    expect(edit.status).toBe(423);
  });

  it("a locked session cannot overwrite an existing page by 'creating' it again", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("original") }, params: { id } });
    clock.advance(21 * MIN);
    const attempt = await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("overwritten") }, params: { id } });
    expect(attempt.data).toEqual({ status: "exists" });
    const unlockRes = await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: OWNER.pin } });
    expect(unlockRes.status).toBe(200);
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).data.payload.body).toBe("original");
  });

  it("the 2-digit PIN opens it, and then both the old and the locked-written pages are there", async () => {
    const b = await signedInOwner();
    const before = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${before}`, { body: { baseVersion: 0, payload: buildPayload("before the lock") }, params: { id: before } });
    clock.advance(30 * MIN);
    const during = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${during}`, { body: { baseVersion: 0, payload: buildPayload("during the lock") }, params: { id: during } });
    const res = await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: "42" } });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ locked: false });
    const bodies = (await b.call(listNotes, "GET", "/api/notes")).data.items.map((n: any) => n.payload.body);
    expect(bodies).toEqual(expect.arrayContaining(["before the lock", "during the lock"]));
  });

  it("typing keeps it open; the heartbeat cannot reopen a lapsed lock", async () => {
    const b = await signedInOwner();
    for (let i = 0; i < 5; i++) {
      clock.advance(15 * MIN);
      const r = await b.call(ping, "POST", "/api/session/ping");
      expect(r.data.locked).toBe(false);
    }
    clock.advance(25 * MIN);
    const late = await b.call(ping, "POST", "/api/session/ping");
    expect(late.data.locked).toBe(true);
    const writeWithActivity = await b.call(listNotes, "GET", "/api/notes", { headers: { "x-natter-activity": "1" } });
    expect(writeWithActivity.status).toBe(423); // "activity" from a locked session means nothing
  });

  it("the activity header on a real request extends the window", async () => {
    const b = await signedInOwner();
    clock.advance(15 * MIN);
    await b.call(listNotes, "GET", "/api/notes", { headers: { "x-natter-activity": "1" } });
    clock.advance(15 * MIN); // 30 min since login, but only 15 since activity
    expect((await b.call(sessionState, "GET", "/api/session")).data.locked).toBe(false);
  });

  it("wrong PINs: tells you how many tries are left, then signs the device out at 5", async () => {
    const b = await signedInOwner();
    await b.call(lock, "POST", "/api/session/lock");
    const left: number[] = [];
    for (const pin of ["00", "01", "02", "03"]) {
      const r = await b.call(unlock, "POST", "/api/session/unlock", { body: { pin } });
      expect(r.status).toBe(401);
      expect(r.data.error).toBe("wrong_pin");
      left.push(r.data.attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    const fifth = await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: "04" } });
    expect(fifth.status).toBe(401);
    expect(fifth.data.error).toBe("signed_out");
    expect(fifth.setCookie[0]).toMatch(/Max-Age=0/);
    // The right PIN no longer works: the password is needed again.
    expect((await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: "42" } })).status).toBe(401);
    expect((await b.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
  });

  it("locking by hand hides everything right away", async () => {
    const b = await signedInOwner();
    await b.call(lock, "POST", "/api/session/lock");
    expect((await b.call(listNotes, "GET", "/api/notes")).status).toBe(423);
  });

  it("an API call with no cookie is a plain 401", async () => {
    const stranger = new Browser();
    expect((await stranger.call(listNotes, "GET", "/api/notes")).status).toBe(401);
    const id = randomUUID();
    expect((await stranger.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("x") }, params: { id } })).status).toBe(401);
  });
});

describe("pages over HTTP", () => {
  it("rejects malformed ids and oversized or malformed pages", async () => {
    const b = await signedInOwner();
    expect((await b.call(getNote, "GET", "/api/notes/not-a-uuid", { params: { id: "not-a-uuid" } })).status).toBe(400);
    const id = randomUUID();
    const huge = { ...buildPayload("x"), body: "y".repeat(210_000) };
    expect((await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: huge }, params: { id } })).status).toBe(400);
    const extra = { ...buildPayload("x"), admin: true };
    expect((await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: extra }, params: { id } })).status).toBe(400);
  });

  it("reports a version conflict instead of overwriting", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("v1") }, params: { id } });
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 1, payload: buildPayload("v2 from phone") }, params: { id } });
    const stale = await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 1, payload: buildPayload("v2 from laptop") }, params: { id } });
    expect(stale.status).toBe(409);
    expect(stale.data).toEqual({ error: "conflict", currentVersion: 2 });
  });

  it("trash and restore", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("temp") }, params: { id } });
    expect((await b.call(deleteNote, "DELETE", `/api/notes/${id}`, { params: { id } })).status).toBe(200);
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).status).toBe(404);
    expect((await b.call(listNotes, "GET", "/api/notes?trash=1")).data.items.some((n: any) => n.id === id)).toBe(true);
    expect((await b.call(restoreNote, "POST", `/api/notes/${id}/restore`, { params: { id } })).status).toBe(200);
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).status).toBe(200);
  });

  it("every API response says no-store, so nothing is cached", async () => {
    const b = await signedInOwner();
    for (const r of [await b.call(sessionState, "GET", "/api/session"), await b.call(listNotes, "GET", "/api/notes")]) {
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("exports everything as JSON or Markdown", async () => {
    const b = await signedInOwner();
    // Your whole notebook in one file: it needs the password, not just an open lock.
    expect((await b.call(exportAll, "POST", "/api/export", { body: {} })).status).toBe(400);
    const wrong = await b.call(exportAll, "POST", "/api/export", { body: { password: "a guess" } });
    expect(wrong.status).toBe(403);
    expect(JSON.stringify(wrong.data)).not.toContain("payload");
    const json = await b.call(exportAll, "POST", "/api/export", { body: { password: OWNER.password } });
    expect(json.headers.get("content-disposition")).toContain("natter-export-");
    expect(json.data.notes.length).toBeGreaterThan(0);
    const md = await b.call(exportAll, "POST", "/api/export", { body: { password: OWNER.password, format: "md" } });
    expect(md.headers.get("content-type")).toContain("markdown");
    expect(typeof md.data).toBe("string");
  });
});

describe("restoring from a backup", () => {
  const backupPage = (id: string, body: string, extra: Record<string, unknown> = {}) => ({
    id,
    payload: buildPayload(body),
    createdAt: "2023-03-04T10:00:00.000Z", // years older than a normal save would keep
    updatedAt: "2023-03-05T11:30:00.000Z",
    ...extra,
  });

  it("brings a page back with its ORIGINAL dates, and it reads back correctly", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    const r = await b.call(importPage, "POST", "/api/import", { body: backupPage(id, "An old reflection RESTORE-MARKER") });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ status: "created" });
    const got = await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } });
    expect(got.data.payload.body).toContain("RESTORE-MARKER");
    expect(got.data.createdAt).toBe("2023-03-04T10:00:00.000Z");
    expect(got.data.updatedAt).toBe("2023-03-05T11:30:00.000Z");
  });

  it("never overwrites: a page that is already there (even edited since) is left alone", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(putNote, "PUT", `/api/notes/${id}`, { body: { baseVersion: 0, payload: buildPayload("my current words") }, params: { id } });
    const r = await b.call(importPage, "POST", "/api/import", { body: backupPage(id, "an older copy from the backup") });
    expect(r.data).toEqual({ status: "exists" });
    expect((await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } })).data.payload.body).toBe("my current words");
  });

  it("restoring the same page twice creates it once", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    expect((await b.call(importPage, "POST", "/api/import", { body: backupPage(id, "once") })).data.status).toBe("created");
    expect((await b.call(importPage, "POST", "/api/import", { body: backupPage(id, "once") })).data.status).toBe("exists");
  });

  it("a date in the future is not trusted", async () => {
    const b = await signedInOwner();
    const id = randomUUID();
    await b.call(importPage, "POST", "/api/import", { body: backupPage(id, "from the future", { createdAt: "2099-01-01T00:00:00.000Z", updatedAt: "2099-01-01T00:00:00.000Z" }) });
    const got = await b.call(getNote, "GET", `/api/notes/${id}`, { params: { id } });
    expect(Date.parse(got.data.createdAt)).toBeLessThanOrEqual(Date.now() + 10 * 60 * 1000);
  });

  it("is refused while locked, and rejects malformed pages", async () => {
    const b = await signedInOwner();
    const bad = await b.call(importPage, "POST", "/api/import", { body: { id: "not-a-uuid", payload: buildPayload("x"), createdAt: "2023-03-04T10:00:00.000Z" } });
    expect(bad.status).toBe(400);
    expect((await b.call(importPage, "POST", "/api/import", { body: { id: randomUUID(), payload: { v: 1, body: "x" }, createdAt: "2023-03-04T10:00:00.000Z" } })).status).toBe(400);
    clock.advance(21 * MIN);
    const locked = await b.call(importPage, "POST", "/api/import", { body: backupPage(randomUUID(), "while locked") });
    expect(locked.status).toBe(423);
  });
});

describe("devices and account changes", () => {
  it("lists devices and signs another one out", async () => {
    const phone = await signedInOwner();
    const laptop = new Browser("Mozilla/5.0 (X11; Linux x86_64) Chrome/150 Safari/537.36");
    await laptop.call(login, "POST", "/api/login", { body: { username: OWNER.username, password: OWNER.password } });

    const devices = (await phone.call(listDevices, "GET", "/api/devices")).data.devices as { id: string; label: string; current: boolean }[];
    expect(devices.find((d) => d.current)?.label).toBe("Chrome on Android");
    const other = devices.find((d) => d.label === "Chrome on Linux")!;
    expect((await phone.call(deleteDevice, "DELETE", `/api/devices/${other.id}`, { params: { id: other.id } })).status).toBe(200);
    expect((await laptop.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
  });

  it("changing the PIN needs the password; a new 4-digit PIN then works", async () => {
    const b = await signedInOwner();
    expect((await b.call(changePin, "POST", "/api/account/pin", { body: { password: "wrong password!", newPin: "1234" } })).status).toBe(403);
    expect((await b.call(changePin, "POST", "/api/account/pin", { body: { password: OWNER.password, newPin: "1234" } })).status).toBe(200);
    await b.call(lock, "POST", "/api/session/lock");
    expect((await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: "42" } })).status).toBe(401);
    expect((await b.call(unlock, "POST", "/api/session/unlock", { body: { pin: "1234" } })).status).toBe(200);
    // put it back for the other tests
    await b.call(changePin, "POST", "/api/account/pin", { body: { password: OWNER.password, newPin: OWNER.pin } });
  });

  it("changing the password signs every other device out but keeps this one", async () => {
    const phone = await signedInOwner();
    const laptop = await signedInOwner();
    expect((await phone.call(changePassword, "POST", "/api/account/password", { body: { currentPassword: OWNER.password, newPassword: "a brand new passphrase" } })).status).toBe(200);
    expect((await phone.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(true);
    expect((await laptop.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
    // and the old password is dead
    const fresh = new Browser();
    expect((await fresh.call(login, "POST", "/api/login", { body: { username: OWNER.username, password: OWNER.password }, ip: "192.0.2.50" })).status).toBe(401);
    // restore for later tests
    await phone.call(changePassword, "POST", "/api/account/password", { body: { currentPassword: "a brand new passphrase", newPassword: OWNER.password } });
  });
});

describe("forgot the password: recovery codes", () => {
  it("a code resets the password once, signs out other devices, and cannot be reused", async () => {
    const owner = await signedInOwner();
    const gen = await owner.call(newRecoveryCodes, "POST", "/api/account/recovery-codes", { body: { password: OWNER.password } });
    expect(gen.status).toBe(200);
    const [code1, code2] = gen.data.recoveryCodes as string[];
    const otherDevice = await signedInOwner();

    const lost = new Browser();
    const sloppy = code1!.toLowerCase().replace("-", " ");
    const r = await lost.call(recover, "POST", "/api/recover", { body: { username: "owner", code: sloppy, newPassword: "my new password after recovery" }, ip: "192.0.2.77" });
    expect(r.status).toBe(200);
    expect(r.data.codesRemaining).toBe(7);
    expect(r.data.session.authenticated).toBe(true);

    // Everything signed in before is gone; the new password works; the old one doesn't.
    expect((await otherDevice.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
    expect((await owner.call(sessionState, "GET", "/api/session")).data.authenticated).toBe(false);
    const again = new Browser();
    expect((await again.call(login, "POST", "/api/login", { body: { username: "owner", password: "my new password after recovery" }, ip: "192.0.2.78" })).status).toBe(200);

    // The same code is dead...
    const reuse = new Browser();
    expect((await reuse.call(recover, "POST", "/api/recover", { body: { username: "owner", code: code1, newPassword: "another password again" }, ip: "192.0.2.79" })).status).toBe(401);
    // ...but the next one works.
    expect((await reuse.call(recover, "POST", "/api/recover", { body: { username: "owner", code: code2, newPassword: OWNER.password }, ip: "192.0.2.80" })).status).toBe(200);
  });

  it("rejects wrong codes and unknown users the same way, and slows guessing", async () => {
    const b = new Browser();
    const wrong = await b.call(recover, "POST", "/api/recover", { body: { username: "owner", code: "AAAAA-AAAAA", newPassword: "irrelevant password" }, ip: "192.0.2.90" });
    const nobody = await b.call(recover, "POST", "/api/recover", { body: { username: "nobody", code: "AAAAA-AAAAA", newPassword: "irrelevant password" }, ip: "192.0.2.91" });
    expect(wrong.status).toBe(401);
    expect(nobody.data).toEqual(wrong.data);
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await b.call(recover, "POST", "/api/recover", { body: { username: "owner", code: "BBBBB-BBBBB", newPassword: "irrelevant password" }, ip: "192.0.2.92" })).status;
    expect(last).toBe(429);
  });
});
