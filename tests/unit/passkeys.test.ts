import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import type { Db } from "@/db";
import { passkeys, sessions, users } from "@/db/schema";
import { now } from "@/server/clock";
import { ApiError } from "@/server/http";
import { hashPassword, hashPin } from "@/server/auth";
import { beginAuthentication, beginRegistration, finishAuthentication, listPasskeys, removePasskey, takeChallenge } from "@/server/passkeys";
import { createSession, loadSession, lockSession } from "@/server/session";
import { MIN, fakeClock, freshDb, useTestEnv } from "../helpers";

let db: Db;
let clock: ReturnType<typeof fakeClock>;
let userId: string;

async function newUser(username: string) {
  const [u] = await db
    .insert(users)
    .values({ username, passwordHash: await hashPassword("correct horse battery"), pinHash: await hashPin("42"), pinLength: 2 })
    .returning();
  return u!.id;
}

async function newSession(uid = userId) {
  const { token } = await createSession(db, uid, "Chrome on Android");
  return (await loadSession(db, token))!;
}

async function addKey(uid = userId, id = "cred-abc") {
  await db.insert(passkeys).values({ id, userId: uid, publicKey: Buffer.from([1, 2, 3]), counter: 0, transports: "internal", label: "Phone" });
}

async function stillLocked(sessionId: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
  return row!.unlockedUntil.getTime() <= now().getTime();
}

const bogus = (id: string): AuthenticationResponseJSON => ({
  id,
  rawId: id,
  type: "public-key",
  clientExtensionResults: {},
  response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" },
});

beforeAll(async () => {
  useTestEnv();
  db = await freshDb();
});

beforeEach(async () => {
  clock?.restore();
  clock = fakeClock();
  await db.delete(sessions);
  await db.delete(passkeys);
  await db.delete(users);
  userId = await newUser("owner");
});

afterAll(() => clock?.restore());

describe("fingerprint challenges", () => {
  it("can be used once, and only once", async () => {
    const ctx = await newSession();
    const opts = await beginRegistration(db, ctx);
    expect(await takeChallenge(db, ctx.session.id, "reg")).toBe(opts.challenge);
    expect(await takeChallenge(db, ctx.session.id, "reg")).toBeNull();
  });

  it("two simultaneous attempts cannot both succeed", async () => {
    const ctx = await newSession();
    await beginRegistration(db, ctx);
    const results = await Promise.all(Array.from({ length: 8 }, () => takeChallenge(db, ctx.session.id, "reg")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("expires after 5 minutes", async () => {
    const ctx = await newSession();
    await beginRegistration(db, ctx);
    clock.advance(5 * MIN + 1000);
    expect(await takeChallenge(db, ctx.session.id, "reg")).toBeNull();
  });

  it("a challenge made for adding a fingerprint cannot be used to unlock, or the other way round", async () => {
    const ctx = await newSession();
    await addKey();
    await beginRegistration(db, ctx);
    expect(await takeChallenge(db, ctx.session.id, "auth")).toBeNull();
    await beginAuthentication(db, ctx);
    expect(await takeChallenge(db, ctx.session.id, "reg")).toBeNull();
  });

  it("belongs to one session: another device cannot take it", async () => {
    const a = await newSession();
    const b = await newSession();
    await beginRegistration(db, a);
    expect(await takeChallenge(db, b.session.id, "reg")).toBeNull();
    expect(await takeChallenge(db, a.session.id, "reg")).not.toBeNull();
  });
});

describe("opening the lock by fingerprint", () => {
  it("says there is nothing to use when no fingerprint was ever added", async () => {
    const ctx = await newSession();
    await expect(beginAuthentication(db, ctx)).rejects.toMatchObject({ status: 404, code: "no_passkey" });
  });

  it("offers only this person's own keys", async () => {
    const other = await newUser("someone-else");
    await addKey(other, "their-key");
    await addKey(userId, "my-key");
    const opts = await beginAuthentication(db, await newSession());
    expect(opts.allowCredentials?.map((c) => c.id)).toEqual(["my-key"]);
  });

  it("refuses an answer that arrives without a fresh challenge, and leaves the lock closed", async () => {
    await addKey();
    const ctx = await newSession();
    await lockSession(db, ctx.session.id);
    const err = await finishAuthentication(db, ctx, bogus("cred-abc")).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "challenge_expired" });
    expect(await stillLocked(ctx.session.id)).toBe(true);
  });

  it("refuses a forged answer even with a fresh challenge, and spends the challenge", async () => {
    await addKey();
    const ctx = await newSession();
    await lockSession(db, ctx.session.id);
    await beginAuthentication(db, ctx);
    await expect(finishAuthentication(db, ctx, bogus("cred-abc"))).rejects.toMatchObject({ status: 401, code: "passkey_rejected" });
    // The same challenge cannot be tried again.
    await expect(finishAuthentication(db, ctx, bogus("cred-abc"))).rejects.toMatchObject({ code: "challenge_expired" });
    expect(await stillLocked(ctx.session.id)).toBe(true);
  });

  it("refuses a key that belongs to someone else", async () => {
    const other = await newUser("someone-else");
    await addKey(other, "their-key");
    const ctx = await newSession();
    await lockSession(db, ctx.session.id);
    await addKey(userId, "my-key");
    await beginAuthentication(db, ctx);
    await expect(finishAuthentication(db, ctx, bogus("their-key"))).rejects.toMatchObject({ status: 401 });
  });
});

describe("managing fingerprints", () => {
  it("lists and removes only your own", async () => {
    const other = await newUser("someone-else");
    await addKey(userId, "mine");
    await addKey(other, "theirs");
    expect((await listPasskeys(db, userId)).map((p) => p.id)).toEqual(["mine"]);
    expect(await removePasskey(db, userId, "theirs")).toBe(false);
    expect(await removePasskey(db, userId, "mine")).toBe(true);
    expect(await listPasskeys(db, userId)).toEqual([]);
  });

  it("stops at five", async () => {
    for (let i = 0; i < 5; i++) await addKey(userId, `k${i}`);
    await expect(beginRegistration(db, await newSession())).rejects.toMatchObject({ status: 409, code: "too_many_passkeys" });
  });
});
