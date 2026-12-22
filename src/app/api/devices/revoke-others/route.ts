import { route } from "@/server/http";
import { destroyOtherSessions } from "@/server/session";

/** "Sign out everywhere else." */
export const POST = route("unlocked", async ({ db, auth }) => {
  await destroyOtherSessions(db, auth!.user.id, auth!.session.id);
  return { ok: true };
});
