import { readItems, toSvg } from "@/lib/ink";
import type { NoteView } from "@/lib/note";
import { splitPage, styleLine, toMarkdown } from "@/lib/page";

/** The readable forms of a backup. The JSON one is the only form that can be restored. */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const UNREADABLE = "(this page could not be decrypted)";

/** Each page as text parts and finished pictures, in order. */
function* parts(note: NoteView): Generator<{ text: string } | { svg: string; words: string }> {
  const blocks = new Map((note.payload?.blocks ?? []).map((b) => [b.id, b]));
  for (const s of splitPage(note.payload?.body ?? UNREADABLE, (id) => blocks.has(id))) {
    if (s.type === "text") {
      if (s.text.trim()) yield { text: s.text };
    } else {
      const b = blocks.get(s.id)!;
      const items = readItems(b.items);
      if (items.length) yield { svg: toSvg(items), words: b.text };
    }
  }
}

export function asMarkdown(notes: NoteView[]): string {
  return notes
    .map((n) => {
      const date = n.createdAt.replace("T", " ").slice(0, 16);
      const tags = n.payload?.tags.length ? `\nTags: ${n.payload.tags.map((t) => `#${t}`).join(" ")}` : "";
      const body = [...parts(n)]
        .map((p) => ("text" in p ? toMarkdown(p.text) : `![${(p.words || "drawing").replace(/[[\]]/g, "")}](data:image/svg+xml;base64,${Buffer.from(p.svg).toString("base64")})`))
        .join("\n\n");
      return `## ${date}${tags}\n\n${body}`;
    })
    .join("\n\n---\n\n");
}

function lineHtml(line: string): string {
  const { kind, tokens } = styleLine(line);
  const inner = tokens
    .map((t) => (t.type === "link" ? `<a href="${esc(t.href)}" rel="noreferrer">${esc(t.text)}</a>` : t.type === "marker" && kind !== "open" && kind !== "done" ? "" : esc(t.text)))
    .join("");
  return `<div class="${kind}">${inner || "&nbsp;"}</div>`;
}

/** One self-contained file that opens in any browser, with the drawings in place. Good for reading and printing. */
export function asWebPage(notes: NoteView[], exportedAt: Date): string {
  const pages = notes
    .map((n) => {
      const when = new Date(n.createdAt).toUTCString().replace(/:\d\d GMT$/, " UTC");
      const inner = [...parts(n)].map((p) => ("text" in p ? p.text.split("\n").map(lineHtml).join("") : `<figure>${p.svg}</figure>`)).join("");
      return `<article><time>${esc(when)}</time>${inner}</article>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>Natter, ${exportedAt.toISOString().slice(0, 10)}</title>
<style>
body{max-width:40rem;margin:2rem auto;padding:0 1rem;font:1.1rem/1.6 Georgia,serif;color:#2a2520;background:#fbf7ee;overflow-wrap:anywhere}
article{padding:1.5rem 0;border-bottom:1px solid #d3c6ac;break-inside:avoid-page}
time{display:block;margin-bottom:.5rem;font:.8rem system-ui,sans-serif;color:#8b8173}
article div{white-space:pre-wrap}
.done{color:#8b8173;text-decoration:line-through}.quote{padding-left:.8rem;border-left:3px solid #2b5963;color:#5b5246}
.heading{font-size:1.25em;font-weight:600}.bullet{padding-left:1.1rem}.bullet::before{content:"•";margin-left:-1rem;margin-right:.5rem}
figure{margin:1rem 0}svg{max-width:100%;height:auto}a{color:#2b5963}
</style></head><body>
<p>${notes.length} ${notes.length === 1 ? "page" : "pages"}, oldest first. Saved from Natter on ${exportedAt.toISOString().slice(0, 10)}. This file is not encrypted.</p>
${pages}
</body></html>
`;
}
