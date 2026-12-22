import { z } from "zod";
import { ApiError, route } from "@/server/http";
import { getVersion } from "@/server/notes";

/** One earlier version in full, drawings included. Bringing it back is an ordinary save. */
export const GET = route<{ id: string; version: string }>("unlocked", async ({ db, auth, params }) => {
  const version = Number(params.version);
  if (!z.uuid().safeParse(params.id).success || !Number.isInteger(version) || version < 1) throw new ApiError(400, "invalid_id");
  const payload = await getVersion(db, auth!.user.id, params.id, version);
  if (!payload) throw new ApiError(404, "not_found");
  return { version, payload };
});
