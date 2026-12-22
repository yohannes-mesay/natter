import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { passkeys, sessions } from "@/db/schema";
import { now } from "./clock";
import { getEnv } from "./env";
import { ApiError } from "./http";
import { openLock, type SessionContext } from "./session";

/**
 * Fingerprint unlock (a passkey on this phone). It is only a faster way to open the Level 2 lock:
 *  - the sensor check happens on the phone; Natter never sees a fingerprint,
 *  - the server verifies a signature from a key that was registered while unlocked and with the password,
 *  - it opens the lock exactly like a correct PIN, and never replaces the Level 1 sign-in.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_PASSKEYS = 5;

const rpID = () => new URL(getEnv().APP_ORIGIN).hostname;
const transportsOf = (csv: string) => (csv ? csv.split(",") : []);

type Purpose = "reg" | "auth";

async function storeChallenge(db: Db, sessionId: string, purpose: Purpose, challenge: string) {
  await db
    .update(sessions)
    .set({ challenge: `${purpose}:${challenge}`, challengeExpiresAt: new Date(now().getTime() + CHALLENGE_TTL_MS) })
    .where(eq(sessions.id, sessionId));
}

/** Returns the challenge once. A second call, a late call, or a call for the other purpose gets null. */
export async function takeChallenge(db: Db, sessionId: string, purpose: Purpose): Promise<string | null> {
  const [row] = await db
    .select({ c: sessions.challenge, exp: sessions.challengeExpiresAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row?.c || !row.exp || row.exp.getTime() <= now().getTime() || !row.c.startsWith(`${purpose}:`)) return null;
  // Clear it only if it is still the same value: two simultaneous attempts cannot both win.
  const claimed = await db
    .update(sessions)
    .set({ challenge: null, challengeExpiresAt: null })
    .where(and(eq(sessions.id, sessionId), eq(sessions.challenge, row.c)))
    .returning({ id: sessions.id });
  return claimed.length ? row.c.slice(purpose.length + 1) : null;
}

export async function listPasskeys(db: Db, userId: string) {
  const rows = await db.select().from(passkeys).where(eq(passkeys.userId, userId));
  return rows.map((p) => ({ id: p.id, label: p.label, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null }));
}

export async function removePasskey(db: Db, userId: string, id: string): Promise<boolean> {
  const gone = await db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, userId))).returning({ id: passkeys.id });
  return gone.length > 0;
}

// ── adding a fingerprint ──

export async function beginRegistration(db: Db, auth: SessionContext) {
  const mine = await db.select().from(passkeys).where(eq(passkeys.userId, auth.user.id));
  if (mine.length >= MAX_PASSKEYS) throw new ApiError(409, "too_many_passkeys");
  const options = await generateRegistrationOptions({
    rpName: "Natter",
    rpID: rpID(),
    userName: auth.user.username,
    userID: new TextEncoder().encode(auth.user.id),
    attestationType: "none", // we don't need to know what kind of phone it is
    excludeCredentials: mine.map((p) => ({ id: p.id, transports: transportsOf(p.transports) })),
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "discouraged", userVerification: "required" },
  });
  await storeChallenge(db, auth.session.id, "reg", options.challenge);
  return options;
}

export async function finishRegistration(db: Db, auth: SessionContext, response: RegistrationResponseJSON, label: string) {
  const challenge = await takeChallenge(db, auth.session.id, "reg");
  if (!challenge) throw new ApiError(400, "challenge_expired");
  let credential;
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: getEnv().APP_ORIGIN,
      expectedRPID: rpID(),
      requireUserVerification: true,
    });
    if (!result.verified) throw new Error("not verified");
    credential = result.registrationInfo.credential;
  } catch {
    throw new ApiError(400, "passkey_rejected");
  }
  const transports = credential.transports ?? response.response.transports ?? [];
  const inserted = await db
    .insert(passkeys)
    .values({
      id: credential.id,
      userId: auth.user.id,
      publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter,
      transports: transports.join(","),
      label: label.slice(0, 60) || "This device",
    })
    .onConflictDoNothing()
    .returning({ id: passkeys.id });
  if (!inserted.length) throw new ApiError(409, "passkey_exists");
}

// ── using it to open the lock ──

export async function beginAuthentication(db: Db, auth: SessionContext) {
  const mine = await db.select().from(passkeys).where(eq(passkeys.userId, auth.user.id));
  if (!mine.length) throw new ApiError(404, "no_passkey");
  const options = await generateAuthenticationOptions({
    rpID: rpID(),
    allowCredentials: mine.map((p) => ({ id: p.id, transports: transportsOf(p.transports) })),
    userVerification: "required",
  });
  await storeChallenge(db, auth.session.id, "auth", options.challenge);
  return options;
}

export async function finishAuthentication(db: Db, auth: SessionContext, response: AuthenticationResponseJSON): Promise<Date> {
  const challenge = await takeChallenge(db, auth.session.id, "auth");
  if (!challenge) throw new ApiError(400, "challenge_expired");
  // Only this person's own keys count.
  const [pk] = await db.select().from(passkeys).where(and(eq(passkeys.id, response.id), eq(passkeys.userId, auth.user.id)));
  if (!pk) throw new ApiError(401, "passkey_rejected");
  let newCounter: number;
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: getEnv().APP_ORIGIN,
      expectedRPID: rpID(),
      credential: { id: pk.id, publicKey: new Uint8Array(pk.publicKey), counter: pk.counter, transports: transportsOf(pk.transports) },
      requireUserVerification: true,
    });
    if (!result.verified) throw new Error("not verified");
    newCounter = result.authenticationInfo.newCounter;
  } catch {
    throw new ApiError(401, "passkey_rejected");
  }
  await db.update(passkeys).set({ counter: newCounter, lastUsedAt: now() }).where(eq(passkeys.id, pk.id));
  return openLock(db, auth.session.id);
}
