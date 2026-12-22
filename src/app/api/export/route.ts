import { now } from "@/server/clock";
import { asMarkdown, asWebPage } from "@/server/export";
import { z } from "zod";
import { readJson, route } from "@/server/http";
import { listNotes, type NoteView } from "@/server/notes";
import { requirePassword } from "@/server/reauth";

const FORMATS = {
  json: { ext: "json", type: "application/json; charset=utf-8" },
  md: { ext: "md", type: "text/markdown; charset=utf-8" },
  html: { ext: "html", type: "text/html; charset=utf-8" },
} as const;

const body = z.object({ password: z.string().max(200), format: z.enum(["json", "md", "html"]).default("json") });

/**
 * Your real backup: every page, decrypted, as one download. JSON keeps everything and can be restored;
 * "html" is a readable copy for any browser, "md" is for other note apps.
 *
 * It hands over everything at once, so it asks for the password as well as an open lock: someone
 * holding your unlocked phone can read what's on screen, but can't walk away with the whole notebook.
 * Wrong passwords are slowed down.
 */
export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { password, format } = await readJson(req, body);
  await requirePassword(db, auth!.user, password);
  const all: NoteView[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listNotes>> = await listNotes(db, auth!.user.id, { limit: 100, cursor, full: true });
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  const at = now();
  const oldestFirst = [...all].reverse();
  const text =
    format === "md" ? asMarkdown(oldestFirst) : format === "html" ? asWebPage(oldestFirst, at) : JSON.stringify({ exportedAt: at.toISOString(), count: all.length, notes: all }, null, 2);
  return new Response(text, {
    headers: {
      "cache-control": "no-store",
      "content-type": FORMATS[format].type,
      "content-disposition": `attachment; filename="natter-export-${at.toISOString().slice(0, 10)}.${FORMATS[format].ext}"`,
    },
  });
});
