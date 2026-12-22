import { z } from "zod";
import { ApiError, route } from "@/server/http";
import { restoreNote } from "@/server/notes";

export const POST = route<{ id: string }>("unlocked", async ({ db, auth, params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw new ApiError(400, "invalid_id");
  if (!(await restoreNote(db, auth!.user.id, id.data))) throw new ApiError(404, "not_found");
  return { ok: true };
});
