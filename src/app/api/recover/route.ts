import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { recoveryCodes, sessions, users } from "@/db/schema";
import { hashPassword, hashPin, hashRecoveryCode, passwordSchema, pinSchema, recoveryCodeSchema, verifyPassword } from "@/server/auth";
import { now } from "@/server/clock";
import { ApiError, clientIpKey, readJson, route, sessionCookie, sessionState, tooManyAttempts } from "@/server/http";
import { createSession, deviceLabelFromUserAgent, loadSession } from "@/server/session";
import { checkThrottle, clearThrottle, recordFailure } from "@/server/throttle";

const body = z.object({
  username: z.string().trim().toLowerCase().max(64),
  code: recoveryCodeSchema,
  newPassword: passwordSchema,
  newPin: pinSchema.optional(),
});

/**
 * Forgot the password: use one of the 8 single-use recovery codes to set a new one.
 * Signs out every other device, then signs this one in.
 */
export const POST = route("public", async ({ req, db, cookies }) => {
  const input = await readJson(req, body);
  const keys = ["recover:global", `recover:ip:${clientIpKey(req)}`];
  const state = await checkThrottle(db, keys);
  if (!state.allowed) throw tooManyAttempts(state.retryAfterSec);

  const [user] = await db.select().from(users).where(eq(users.username, input.username)).limit(1);
  const codeHash = hashRecoveryCode(input.code);

  // Burn the same time whether or not the user exists.
  if (!user) await verifyPassword(null, "x");

  const newPasswordHash = await hashPassword(input.newPassword);
  const newPinHash = input.newPin ? await hashPin(input.newPin) : null;

  const claimed = user
    ? await db.transaction(async (tx) => {
        // Single use, even if two requests race: only one UPDATE can flip usedAt from NULL.
        const [code] = await tx
          .update(recoveryCodes)
          .set({ usedAt: now() })
          .where(and(eq(recoveryCodes.userId, user.id), eq(recoveryCodes.codeHash, codeHash), isNull(recoveryCodes.usedAt)))
          .returning({ id: recoveryCodes.id });
        if (!code) return false;
        await tx
          .update(users)
          .set({
            passwordHash: newPasswordHash,
            ...(newPinHash && input.newPin ? { pinHash: newPinHash, pinLength: input.newPin.length } : {}),
          })
          .where(eq(users.id, user.id));
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
        return true;
      })
    : false;

  if (!user || !claimed) {
    await recordFailure(db, keys);
    throw new ApiError(401, "invalid_code");
  }

  await clearThrottle(db, keys);
  const { token } = await createSession(db, user.id, deviceLabelFromUserAgent(req.headers.get("user-agent")));
  cookies.push(sessionCookie(token));
  const remaining = await db
    .select({ id: recoveryCodes.id })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, user.id), isNull(recoveryCodes.usedAt)));
  return { session: sessionState(await loadSession(db, token)), codesRemaining: remaining.length };
});
