import { z } from "zod";
import type { NotePayload } from "@/lib/note";
import { ApiError, MAX_PAGE_BYTES, readJson, route } from "@/server/http";
import { importNote, notePayloadSchema } from "@/server/notes";

const body = z.object({
  id: z.uuid(),
  payload: notePayloadSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime().optional(),
});

/** Restore one page from a backup. Needs the lock open. Never overwrites an existing page. */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const b = await readJson(req, body, MAX_PAGE_BYTES);
  const r = await importNote(db, auth!.user.id, b.id, b.payload as NotePayload, new Date(b.createdAt), new Date(b.updatedAt ?? b.createdAt));
  if (r.status === "missing_drawings") throw new ApiError(400, "invalid", { message: "This backup is missing the contents of a drawing." });
  return { status: r.status };
});
