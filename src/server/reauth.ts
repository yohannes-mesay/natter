import type { Db } from "@/db";
import type { User } from "@/db/schema";
import { verifyPassword } from "./auth";
import { ApiError, tooManyAttempts } from "./http";
import { checkThrottle, clearThrottle, recordFailure } from "./throttle";

/**
 * Sensitive changes (new PIN, new password, new recovery codes) ask for the password again,
 * so someone holding your unlocked phone can't quietly change them. Failures are throttled.
 */
export async function requirePassword(db: Db, user: User, password: string): Promise<void> {
  const keys = [`reauth:${user.id}`];
  const state = await checkThrottle(db, keys);
  if (!state.allowed) throw tooManyAttempts(state.retryAfterSec);
  if (!(await verifyPassword(user.passwordHash, password))) {
    await recordFailure(db, keys);
    throw new ApiError(403, "wrong_password");
  }
  await clearThrottle(db, keys);
}
