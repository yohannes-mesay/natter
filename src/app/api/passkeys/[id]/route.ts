import { ApiError, route } from "@/server/http";
import { removePasskey } from "@/server/passkeys";

export const DELETE = route<{ id: string }>("unlocked", async ({ db, auth, params }) => {
  if (!(await removePasskey(db, auth!.user.id, params.id))) throw new ApiError(404, "not_found");
  return { ok: true };
});
