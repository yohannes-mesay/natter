import { z } from "zod";
import { ApiError, route } from "@/server/http";
import { listVersions } from "@/server/notes";

/** How this page looked earlier, newest first. Needs the lock to be open. */
export const GET = route<{ id: string }>("unlocked", async ({ db, auth, params }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(400, "invalid_id");
  const versions = await listVersions(db, auth!.user.id, params.id);
  if (!versions) throw new ApiError(404, "not_found");
  return { versions };
});
