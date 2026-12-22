import { and, desc, eq, gt, lt, lte, ne, or, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { Db } from "@/db";
import { sessions, users } from "@/db/schema";
import type { SessionRow, User } from "@/db/schema";
import { verifyPin } from "./auth";
import { now } from "./clock";
import { sha256Hex } from "./crypto";
import { getEnv } from "./env";

/**
 * Two levels, both enforced here on the server:
 *
 *  Level 1 (signed in): a cookie token, valid for SESSION_SLIDING_DAYS since last use,
 *                       and never longer than SESSION_MAX_DAYS in total.
 *  Level 2 (unlocked):  `unlockedUntil` is in the future. It is pushed forward only by real
 *                       activity while still unlocked, and re-opened only by the PIN (or a
 *                       fingerprint passkey) or the password. A lapsed lock cannot be revived
 *                       by a stolen cookie.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SessionContext {
  session: SessionRow;
  user: User;
  locked: boolean;
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export const hashToken = (token: string): string => sha256Hex(token);

export async function createSession(
  db: Db,
  userId: string,
  deviceLabel: string,
): Promise<{ token: string; session: SessionRow }> {
  const env = getEnv();
  const t = now();
  const token = newToken();
  const [session] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      createdAt: t,
      lastSeenAt: t,
      expiresAt: new Date(t.getTime() + env.SESSION_SLIDING_DAYS * DAY_MS),
      absoluteExpiresAt: new Date(t.getTime() + env.SESSION_MAX_DAYS * DAY_MS),
      unlockedUntil: new Date(t.getTime() + env.LOCK_IDLE_MS),
      deviceLabel: deviceLabel.slice(0, 80),
    })
    .returning();
  return { token, session: session! };
}

/** Looks a cookie token up. Returns null for unknown, expired or revoked sessions. */
export async function loadSession(db: Db, token: string | undefined): Promise<SessionContext | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const env = getEnv();
  const t = now();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, hashToken(token)))
    .limit(1);
  if (!row) return null;

  let { session } = row;
  if (session.expiresAt <= t || session.absoluteExpiresAt <= t) {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    return null;
  }

  // Slide the expiry forward, but write at most about once an hour.
  const slidingMs = env.SESSION_SLIDING_DAYS * DAY_MS;
  const writeEveryMs = Math.min(60 * 60 * 1000, slidingMs / 10);
  if (t.getTime() - session.lastSeenAt.getTime() > writeEveryMs) {
    const expiresAt = new Date(Math.min(t.getTime() + slidingMs, session.absoluteExpiresAt.getTime()));
    const [updated] = await db
      .update(sessions)
      .set({ lastSeenAt: t, expiresAt })
      .where(eq(sessions.id, session.id))
      .returning();
    if (updated) session = updated;
  }

  return { session, user: row.user, locked: session.unlockedUntil <= t };
}

/**
 * Real user activity (typing, tapping). Extends the unlock window only if it is still open,
 * so it can never re-open a lock that has lapsed. Returns the new deadline, or null if locked.
 */
export async function recordActivity(db: Db, sessionId: string): Promise<Date | null> {
  const t = now();
  const until = new Date(t.getTime() + getEnv().LOCK_IDLE_MS);
  const [row] = await db
    .update(sessions)
    .set({ unlockedUntil: until })
    .where(and(eq(sessions.id, sessionId), gt(sessions.unlockedUntil, t)))
    .returning({ unlockedUntil: sessions.unlockedUntil });
  return row?.unlockedUntil ?? null;
}

export async function lockSession(db: Db, sessionId: string): Promise<void> {
  await db.update(sessions).set({ unlockedUntil: now() }).where(eq(sessions.id, sessionId));
}

/** Opens the lock. Used after the password, the PIN, or a verified passkey. */
export async function openLock(db: Db, sessionId: string): Promise<Date> {
  const until = new Date(now().getTime() + getEnv().LOCK_IDLE_MS);
  await db.update(sessions).set({ unlockedUntil: until, pinFailures: 0 }).where(eq(sessions.id, sessionId));
  return until;
}

export type PinResult =
  | { ok: true; unlockedUntil: Date }
  | { ok: false; reason: "wrong"; attemptsLeft: number }
  | { ok: false; reason: "signed_out" };

/**
 * Checks a PIN. The attempt is counted BEFORE it is checked, in one atomic statement, so firing
 * many guesses at once cannot exceed the budget. When the budget is spent the session is deleted
 * and the password is needed again.
 */
export async function unlockWithPin(db: Db, ctx: SessionContext, pin: string): Promise<PinResult> {
  const max = getEnv().PIN_MAX_ATTEMPTS;
  const [reserved] = await db
    .update(sessions)
    .set({ pinFailures: sql`${sessions.pinFailures} + 1` })
    .where(and(eq(sessions.id, ctx.session.id), lt(sessions.pinFailures, max)))
    .returning({ used: sessions.pinFailures });

  if (!reserved) {
    await destroySession(db, ctx.session.id);
    return { ok: false, reason: "signed_out" };
  }

  if (await verifyPin(ctx.user.pinHash, pin)) {
    return { ok: true, unlockedUntil: await openLock(db, ctx.session.id) };
  }

  if (reserved.used >= max) {
    await destroySession(db, ctx.session.id);
    return { ok: false, reason: "signed_out" };
  }
  return { ok: false, reason: "wrong", attemptsLeft: max - reserved.used };
}

export async function destroySession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function destroyOtherSessions(db: Db, userId: string, keepSessionId: string | null): Promise<void> {
  const where = keepSessionId
    ? and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId))
    : eq(sessions.userId, userId);
  await db.delete(sessions).where(where);
}

export async function listSessions(db: Db, userId: string) {
  const t = now();
  return db
    .select({
      id: sessions.id,
      deviceLabel: sessions.deviceLabel,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
      unlockedUntil: sessions.unlockedUntil,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, t), gt(sessions.absoluteExpiresAt, t)))
    .orderBy(desc(sessions.lastSeenAt));
}

export async function deleteExpiredSessions(db: Db): Promise<void> {
  const t = now();
  await db.delete(sessions).where(or(lte(sessions.expiresAt, t), lte(sessions.absoluteExpiresAt, t)));
}

/** "Chrome on Android" style label for the devices list. */
export function deviceLabelFromUserAgent(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const os = /Android/i.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "iOS"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macOS"
          : /Linux|X11/i.test(ua)
            ? "Linux"
            : "Unknown OS";
  const browser = /SamsungBrowser/i.test(ua)
    ? "Samsung Internet"
    : /Edg\//i.test(ua)
      ? "Edge"
      : /Firefox|FxiOS/i.test(ua)
        ? "Firefox"
        : /Chrome|CriOS/i.test(ua)
          ? "Chrome"
          : /Safari/i.test(ua)
            ? "Safari"
            : "Browser";
  return `${browser} on ${os}`;
}
