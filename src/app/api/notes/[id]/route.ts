import { z } from "zod";
import { ApiError, MAX_PAGE_BYTES, json, readJson, route } from "@/server/http";
import { createNote, getNote, notePayloadSchema, saveState, softDeleteNote, updateNote } from "@/server/notes";
import type { NotePayload } from "@/lib/note";

type Params = { id: string };
const idSchema = z.uuid();

function noteId(params: Params): string {
  const parsed = idSchema.safeParse(params.id);
  if (!parsed.success) throw new ApiError(400, "invalid_id");
  return parsed.data;
}

const putBody = z.object({
  /** 0 = create a new page. N = edit the page whose current version is N. */
  baseVersion: z.number().int().min(0),
  payload: notePayloadSchema,
  /** When the page was written on the device (matters for pages written offline). */
  createdAt: z.iso.datetime().optional(),
  /** Keep the page as it is now among its earlier versions (used when bringing an old version back). */
  keepVersion: z.boolean().optional(),
  /** A random label for this save, so the device can recognise it if the reply gets lost. */
  saveId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
});

export const GET = route<Params>("unlocked", async ({ db, auth, params }) => {
  const note = await getNote(db, auth!.user.id, noteId(params));
  if (!note || note.deletedAt) throw new ApiError(404, "not_found");
  return note;
});

/**
 * Save a page. While LOCKED you can create a new page (baseVersion 0) and keep writing to the
 * pages you created in this locked period. You can't read or change anything else.
 */
export const PUT = route<Params>("session", async ({ req, db, auth, params }) => {
  const id = noteId(params);
  const userId = auth!.user.id;
  const { baseVersion, payload, createdAt, keepVersion, saveId } = await readJson(req, putBody, MAX_PAGE_BYTES);
  const clean = payload as NotePayload;
  // Locked: only a page this session itself created while locked may be changed or talked about.
  const ownPagesOnly = auth!.locked ? auth!.session.id : undefined;

  if (baseVersion === 0) {
    const result = await createNote(db, userId, id, clean, { createdAt: createdAt ? new Date(createdAt) : undefined, lockedWriteSession: ownPagesOnly, saveId });
    if (result.status === "created") return { status: "created", version: result.version };
    if (result.status === "missing_drawings") throw new ApiError(409, "drawings_needed");
    // Already saved (a retry). About a page from before the lock, a locked session learns nothing more than that.
    return { status: "exists", ...(await saveState(db, userId, id, ownPagesOnly)) };
  }

  const result = await updateNote(db, userId, id, baseVersion, clean, { keepVersion, saveId, onlyLockedWriteBy: ownPagesOnly });
  if (result.status === "updated") return result;
  if (result.status === "missing_drawings") throw new ApiError(409, "drawings_needed");
  if (result.status === "conflict") return json({ error: "conflict", currentVersion: result.currentVersion, lastSave: result.lastSave }, 409);
  // Locked: everything that isn't this session's own page answers 423, including ids that don't exist.
  if (auth!.locked) throw new ApiError(423, "locked");
  throw new ApiError(404, "not_found");
});

/** Moves a page to the trash (kept for 30 days). */
export const DELETE = route<Params>("unlocked", async ({ db, auth, params }) => {
  const ok = await softDeleteNote(db, auth!.user.id, noteId(params));
  if (!ok) throw new ApiError(404, "not_found");
  return { ok: true };
});
