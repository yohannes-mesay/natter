import { clearedSessionCookie, route } from "@/server/http";
import { destroySession } from "@/server/session";

/** Ends this device's session completely (not just the lock). */
export const POST = route("public", async ({ db, auth, cookies }) => {
  if (auth) await destroySession(db, auth.session.id);
  cookies.push(clearedSessionCookie());
  return { ok: true };
});
