import { route, sessionState } from "@/server/http";
import { lockSession } from "@/server/session";

/** Lock now. The sign-in stays; the PIN is needed to read again. */
export const POST = route("session", async ({ db, auth }) => {
  if (auth) {
    await lockSession(db, auth.session.id);
    return sessionState({ ...auth, locked: true });
  }
  return sessionState(null);
});
