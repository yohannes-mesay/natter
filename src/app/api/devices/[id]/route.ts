import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { sessions } from "@/db/schema";
import { ApiError, clearedSessionCookie, route } from "@/server/http";

/** Signs one device out. Signing out *this* device also clears its cookie. */
export const DELETE = route<{ id: string }>("unlocked", async ({ db, auth, params, cookies }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw new ApiError(400, "invalid_id");
  const gone = await db
    .delete(sessions)
    .where(and(eq(sessions.id, id.data), eq(sessions.userId, auth!.user.id)))
    .returning({ id: sessions.id });
  if (!gone.length) throw new ApiError(404, "not_found");
  if (id.data === auth!.session.id) cookies.push(clearedSessionCookie());
  return { ok: true };
});
