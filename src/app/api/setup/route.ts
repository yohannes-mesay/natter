import { sql } from "drizzle-orm";
import { z } from "zod";
import { recoveryCodes, users } from "@/db/schema";
import type { Db } from "@/db";
import { generateRecoveryCodes, hashPassword, hashPin, hashRecoveryCode, passwordSchema, pinSchema, usernameSchema } from "@/server/auth";
import { safeEqual } from "@/server/crypto";
import { getEnv } from "@/server/env";
import { ApiError, clientIpKey, readJson, route, sessionCookie, sessionState, tooManyAttempts } from "@/server/http";
import { writeKeyCheck } from "@/server/keycheck";
import { createSession, deviceLabelFromUserAgent, loadSession } from "@/server/session";
import { checkThrottle, clearThrottle, recordFailure } from "@/server/throttle";

const body = z.object({
  token: z.string().max(200),
  username: usernameSchema,
  password: passwordSchema,
  pin: pinSchema,
});

/**
 * First run only: creates the one account. Needs the SETUP_TOKEN from the server's settings,
 * so a stranger who finds a fresh deployment cannot claim it.
 */
export const POST = route("public", async ({ req, db, cookies }) => {
  const input = await readJson(req, body);
  const keys = [`setup:ip:${clientIpKey(req)}`];
  const state = await checkThrottle(db, keys);
  if (!state.allowed) throw tooManyAttempts(state.retryAfterSec);

  if (!safeEqual(input.token, getEnv().SETUP_TOKEN)) {
    await recordFailure(db, keys);
    throw new ApiError(403, "bad_setup_token");
  }

  const passwordHash = await hashPassword(input.password);
  const pinHash = await hashPin(input.pin);
  const codes = generateRecoveryCodes(8);

  const userId = await db.transaction(async (tx) => {
    // One account only, even if two setup requests arrive at the same instant.
    await tx.execute(sql`select pg_advisory_xact_lock(7001)`);
    const existing = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing.length) throw new ApiError(409, "already_set_up");
    const [user] = await tx
      .insert(users)
      .values({ username: input.username, passwordHash, pinHash, pinLength: input.pin.length })
      .returning({ id: users.id });
    await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId: user!.id, codeHash: hashRecoveryCode(c) })));
    await writeKeyCheck(tx as unknown as Db);
    return user!.id;
  });

  await clearThrottle(db, keys);
  const { token } = await createSession(db, userId, deviceLabelFromUserAgent(req.headers.get("user-agent")));
  cookies.push(sessionCookie(token));
  const auth = await loadSession(db, token);
  return { recoveryCodes: codes, keyVersion: getEnv().NOTES_KEY_ACTIVE, session: sessionState(auth) };
});
