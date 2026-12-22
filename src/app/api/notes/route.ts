import { route } from "@/server/http";
import { listNotes, purgeExpiredTrash } from "@/server/notes";

/** All pages, newest first, in batches. Needs the lock to be open. */
export const GET = route("unlocked", async ({ req, db, auth }) => {
  const url = new URL(req.url);
  const cursor = url.searchParams.get("cursor");
  const limit = Number(url.searchParams.get("limit") ?? 100);
  const trashed = url.searchParams.get("trash") === "1";
  if (!cursor && trashed) await purgeExpiredTrash(db, auth!.user.id);
  return listNotes(db, auth!.user.id, { cursor, limit: Number.isFinite(limit) ? limit : 100, trashed });
});
