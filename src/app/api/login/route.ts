import { eq } from "drizzle-orm";
import { z } from "zod";
import { users } from "@/db/schema";
import { verifyPassword } from "@/server/auth";
import { ApiError, clientIpKey, readJson, route, sessionCookie, sessionState, tooManyAttempts } from "@/server/http";
import { purgeExpiredTrash } from "@/server/notes";
import { createSession, deleteExpiredSessions, deviceLabelFromUserAgent, loadSession } from "@/server/session";
import { checkThrottle, clearThrottle, recordFailure } from "@/server/throttle";

const body = z.object({ username: z.string().trim().toLowerCase().max(64), password: z.string().max(200) });

/** Level 1: username + password. The new session starts unlocked. */
export const POST = route("public", async ({ req, db, cookies }) => {
  const input = await readJson(req, body);
  const keys = ["login:global", `login:ip:${clientIpKey(req)}`];

  const state = await checkThrottle(db, keys);
  if (!state.allowed) throw tooManyAttempts(state.retryAfterSec);

  const [user] = await db.select().from(users).where(eq(users.username, input.username)).limit(1);
  const ok = await verifyPassword(user?.passwordHash, input.password); // same work whether or not the user exists
  if (!user || !ok) {
    await recordFailure(db, keys);
    // One message for "no such user" and "wrong password".
    throw new ApiError(401, "invalid_credentials");
  }

  await clearThrottle(db, keys);
  const { token } = await createSession(db, user.id, deviceLabelFromUserAgent(req.headers.get("user-agent")));
  cookies.push(sessionCookie(token));

  // Light housekeeping while we're here.
  await deleteExpiredSessions(db);
  await purgeExpiredTrash(db, user.id);

  return { session: sessionState(await loadSession(db, token)) };
});
