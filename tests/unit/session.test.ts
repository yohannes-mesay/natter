import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { sessions, users } from "@/db/schema";
import { hashPassword, hashPin } from "@/server/auth";
import {
  createSession,
  destroyOtherSessions,
  loadSession,
  lockSession,
  openLock,
  recordActivity,
  unlockWithPin,
  deviceLabelFromUserAgent,
} from "@/server/session";
import { DAY, MIN, fakeClock, freshDb, useTestEnv } from "../helpers";

let db: Db;
let clock: ReturnType<typeof fakeClock>;
let userId: string;

async function newUser(username: string, pin: string) {
  const [u] = await db
    .insert(users)
    .values({ username, passwordHash: await hashPassword("correct horse battery"), pinHash: await hashPin(pin), pinLength: pin.length })
    .returning();
  return u!.id;
}

beforeAll(async () => {
  useTestEnv();
  db = await freshDb();
});

beforeEach(async () => {
  clock?.restore();
  clock = fakeClock();
  await db.delete(sessions);
  await db.delete(users);
  userId = await newUser("owner", "42"); // a 2-digit PIN, as requested
});

afterAll(() => clock?.restore());

describe("Level 1: staying signed in", () => {
  it("starts unlocked after a password login and finds the session by its cookie token", async () => {
    const { token } = await createSession(db, userId, "Chrome on Android");
    const ctx = await loadSession(db, token);
    expect(ctx?.user.username).toBe("owner");
    expect(ctx?.locked).toBe(false);
  });

  it("stores only a hash of the token, never the token", async () => {
    const { token, session } = await createSession(db, userId, "x");
    expect(session.tokenHash).not.toContain(token);
    expect(session.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects unknown, empty and garbage tokens", async () => {
    expect(await loadSession(db, undefined)).toBeNull();
    expect(await loadSession(db, "")).toBeNull();
    expect(await loadSession(db, "x".repeat(43))).toBeNull();
  });

  it("stays valid for 30 days of use and is renewed as you go", async () => {
    const { token } = await createSession(db, userId, "x");
    // Open the app every 20 days: well past the 30-day window if it did not slide.
    for (let i = 0; i < 3; i++) {
      clock.advance(20 * DAY);
      expect(await loadSession(db, token), `day ${(i + 1) * 20}`).not.toBeNull();
    }
  });

  it("expires after 30 days without use", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(31 * DAY);
    expect(await loadSession(db, token)).toBeNull();
    expect(await db.select().from(sessions)).toHaveLength(0); // and is cleaned up
  });

  it("hits the 90-day hard cap even if used every day", async () => {
    const { token } = await createSession(db, userId, "x");
    for (let day = 1; day <= 89; day++) {
      clock.advance(DAY);
      expect(await loadSession(db, token), `day ${day}`).not.toBeNull();
    }
    clock.advance(2 * DAY); // day 91
    expect(await loadSession(db, token)).toBeNull();
  });

  it("signing out other devices keeps only this one", async () => {
    const a = await createSession(db, userId, "phone");
    const b = await createSession(db, userId, "laptop");
    await destroyOtherSessions(db, userId, a.session.id);
    expect(await loadSession(db, a.token)).not.toBeNull();
    expect(await loadSession(db, b.token)).toBeNull();
  });
});

describe("Level 2: the 20-minute lock", () => {
  it("stays unlocked while you are active and locks after 20 idle minutes", async () => {
    const { token, session } = await createSession(db, userId, "x");
    clock.advance(19 * MIN);
    expect((await loadSession(db, token))?.locked).toBe(false);
    clock.advance(2 * MIN); // 21 minutes since the last activity
    expect((await loadSession(db, token))?.locked).toBe(true);
    expect(session.id).toBeTruthy();
  });

  it("activity keeps pushing the lock back", async () => {
    const { token, session } = await createSession(db, userId, "x");
    for (let i = 0; i < 6; i++) {
      clock.advance(15 * MIN); // 90 minutes in total, but never idle for 20
      expect(await recordActivity(db, session.id)).not.toBeNull();
    }
    expect((await loadSession(db, token))?.locked).toBe(false);
  });

  it("a lapsed lock cannot be revived by activity (a stolen cookie gets nothing)", async () => {
    const { token, session } = await createSession(db, userId, "x");
    clock.advance(25 * MIN);
    expect(await recordActivity(db, session.id)).toBeNull();
    expect((await loadSession(db, token))?.locked).toBe(true);
  });

  it("can be locked on demand", async () => {
    const { token, session } = await createSession(db, userId, "x");
    await lockSession(db, session.id);
    expect((await loadSession(db, token))?.locked).toBe(true);
  });

  it("a locked session is still signed in (Level 1 is untouched by the lock)", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(6 * 60 * MIN);
    const ctx = await loadSession(db, token);
    expect(ctx).not.toBeNull();
    expect(ctx?.locked).toBe(true);
  });

  it("opens with a correct 2-digit PIN and then stays unlocked for another 20 minutes", async () => {
    const { token, session } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    const ctx = (await loadSession(db, token))!;
    expect(ctx.locked).toBe(true);
    const result = await unlockWithPin(db, ctx, "42");
    expect(result.ok).toBe(true);
    expect((await loadSession(db, token))?.locked).toBe(false);
    clock.advance(19 * MIN);
    expect((await loadSession(db, token))?.locked).toBe(false);
    expect(session.id).toBeTruthy();
  });

  it("counts wrong PINs and tells you how many tries remain", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    const ctx = (await loadSession(db, token))!;
    const first = await unlockWithPin(db, ctx, "00");
    expect(first).toEqual({ ok: false, reason: "wrong", attemptsLeft: 4 });
    const second = await unlockWithPin(db, ctx, "99");
    expect(second).toEqual({ ok: false, reason: "wrong", attemptsLeft: 3 });
    expect((await loadSession(db, token))?.locked).toBe(true);
  });

  it("a correct PIN resets the wrong-guess counter", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    const ctx = (await loadSession(db, token))!;
    for (const pin of ["00", "01", "02", "03"]) await unlockWithPin(db, ctx, pin);
    expect((await unlockWithPin(db, ctx, "42")).ok).toBe(true);
    clock.advance(30 * MIN);
    const again = (await loadSession(db, token))!;
    expect(await unlockWithPin(db, again, "00")).toEqual({ ok: false, reason: "wrong", attemptsLeft: 4 });
  });

  it("signs the session out after 5 wrong PINs, so a thief gets 5 guesses at most", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    const ctx = (await loadSession(db, token))!;
    const results = [];
    for (const pin of ["00", "01", "02", "03", "04"]) results.push(await unlockWithPin(db, ctx, pin));
    expect(results.slice(0, 4).every((r) => !r.ok && r.reason === "wrong")).toBe(true);
    expect(results[4]).toEqual({ ok: false, reason: "signed_out" });
    expect(await loadSession(db, token)).toBeNull();
    // Even the right PIN no longer helps: the session is gone, the password is needed.
    expect((await unlockWithPin(db, ctx, "42")).ok).toBe(false);
  });

  it("holds the 5-guess limit even when the guesses arrive all at once (even the RIGHT pin is too late)", async () => {
    const { token } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    const ctx = (await loadSession(db, token))!;
    // 40 guesses fired together. The correct PIN is the 11th: past the 5-attempt budget.
    const pins = Array.from({ length: 40 }, (_, i) => String(i + 50).padStart(2, "0"));
    pins.splice(10, 0, "42");
    const results = await Promise.all(pins.map((pin) => unlockWithPin(db, ctx, pin)));
    expect(results.some((r) => r.ok)).toBe(false);
    expect(await loadSession(db, token)).toBeNull();
  });

  it("a PIN of the wrong shape is simply wrong", async () => {
    const { token } = await createSession(db, userId, "x");
    const ctx = (await loadSession(db, token))!;
    expect((await unlockWithPin(db, ctx, "")).ok).toBe(false);
  });

  it("openLock (password/passkey path) unlocks and clears the failure count", async () => {
    const { token, session } = await createSession(db, userId, "x");
    clock.advance(30 * MIN);
    await db.update(sessions).set({ pinFailures: 3 }).where(eq(sessions.id, session.id));
    await openLock(db, session.id);
    const ctx = await loadSession(db, token);
    expect(ctx?.locked).toBe(false);
    expect(ctx?.session.pinFailures).toBe(0);
  });
});

describe("device labels", () => {
  it("names Android Chrome and Samsung Internet", () => {
    expect(deviceLabelFromUserAgent("Mozilla/5.0 (Linux; Android 15; SM-S928B) AppleWebKit/537.36 Chrome/150 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceLabelFromUserAgent("Mozilla/5.0 (Linux; Android 15) SamsungBrowser/27.0 Chrome/150 Mobile Safari/537.36")).toBe("Samsung Internet on Android");
    expect(deviceLabelFromUserAgent(null)).toBe("Unknown device");
  });
});
