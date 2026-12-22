import { readCookie, route, sessionCookieName, sessionState } from "@/server/http";
import { loadSession, recordActivity } from "@/server/session";

/**
 * "The user is still here." Pushes the 20-minute lock back, but only while still unlocked.
 * A lapsed lock stays lapsed: only the PIN, fingerprint or password can open it.
 */
export const POST = route("session", async ({ req, db, auth }) => {
  if (auth && !auth.locked) await recordActivity(db, auth.session.id);
  const fresh = await loadSession(db, readCookie(req, sessionCookieName()));
  return sessionState(fresh);
});
