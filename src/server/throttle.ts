import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { throttle } from "@/db/schema";
import { now } from "./clock";

/**
 * Slows down guessing without ever locking the owner out for long.
 * The first few failures are free (typos). After that each failure doubles the wait,
 * up to 15 minutes. The counter forgets everything after an hour of quiet.
 */
const FREE_FAILURES = 4;
const MAX_DELAY_SEC = 15 * 60;
const FORGET_AFTER_MS = 60 * 60 * 1000;

export type ThrottleState = { allowed: true } | { allowed: false; retryAfterSec: number };

export async function checkThrottle(db: Db, keys: string[]): Promise<ThrottleState> {
  const t = now();
  let worst = 0;
  for (const key of keys) {
    const [row] = await db.select().from(throttle).where(eq(throttle.key, key)).limit(1);
    if (row?.blockedUntil && row.blockedUntil > t) {
      worst = Math.max(worst, Math.ceil((row.blockedUntil.getTime() - t.getTime()) / 1000));
    }
  }
  return worst > 0 ? { allowed: false, retryAfterSec: worst } : { allowed: true };
}

export async function recordFailure(db: Db, keys: string[]): Promise<void> {
  const t = now();
  const resetAt = new Date(t.getTime() + FORGET_AFTER_MS);
  for (const key of keys) {
    const [row] = await db
      .insert(throttle)
      .values({ key, count: 1, resetAt })
      .onConflictDoUpdate({
        target: throttle.key,
        set: {
          count: sql`CASE WHEN ${throttle.resetAt} <= ${t.toISOString()}::timestamptz THEN 1 ELSE ${throttle.count} + 1 END`,
          resetAt,
        },
      })
      .returning({ count: throttle.count });
    const count = row?.count ?? 1;
    if (count > FREE_FAILURES) {
      const delaySec = Math.min(2 ** (count - FREE_FAILURES), MAX_DELAY_SEC);
      await db
        .update(throttle)
        .set({ blockedUntil: new Date(t.getTime() + delaySec * 1000) })
        .where(eq(throttle.key, key));
    }
  }
}

export async function clearThrottle(db: Db, keys: string[]): Promise<void> {
  for (const key of keys) await db.delete(throttle).where(eq(throttle.key, key));
}
