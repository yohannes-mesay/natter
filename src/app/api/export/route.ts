import { now } from "@/server/clock";
import { asMarkdown, asWebPage } from "@/server/export";
import { route } from "@/server/http";
import { listNotes, type NoteView } from "@/server/notes";

const FORMATS = {
  json: { ext: "json", type: "application/json; charset=utf-8" },
  md: { ext: "md", type: "text/markdown; charset=utf-8" },
  html: { ext: "html", type: "text/html; charset=utf-8" },
} as const;

/**
 * Your real backup: every page, decrypted, as one download. JSON keeps everything and can be restored;
 * ?format=html is a readable copy for any browser, ?format=md is for other note apps. Needs the lock open.
 */
export const GET = route("unlocked", async ({ req, db, auth }) => {
  const asked = new URL(req.url).searchParams.get("format") ?? "json";
  const format = asked === "md" || asked === "html" ? asked : "json";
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
