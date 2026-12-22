/**
 * Turns what Android's Share sheet hands over (title / text / url) into the start of a page:
 *
 *   An essay on habits          <- the page title, if the other app sent one
 *
 *   > Small habits compound.    <- the words you selected, as a quote
 *
 *   https://example.com/essay   <- a link alone on a line becomes the page's source
 *
 * Chrome on Android often puts the link inside `text` (alone, or after the selection) instead of `url`,
 * so that case is handled here.
 */
export interface SharedItem {
  title?: string;
  text?: string;
  url?: string;
}

export interface ComposedShare {
  body: string;
  source?: { url: string };
}

const MAX_QUOTE_CHARS = 20_000;
const MAX_URL_CHARS = 2_000;

function cleanUrl(raw: string): string | undefined {
  const t = raw.trim();
  if (t.length > MAX_URL_CHARS || /\s/.test(t)) return undefined;
  try {
    const u = new URL(t);
    return u.protocol === "http:" || u.protocol === "https:" ? t : undefined; // never javascript:, data:, etc.
  } catch {
    return undefined;
  }
}

export function composeShare(item: SharedItem): ComposedShare | null {
  let title = (item.title ?? "").trim();
  let text = (item.text ?? "").trim().slice(0, MAX_QUOTE_CHARS);
  let url = cleanUrl(item.url ?? "");

  if (!url) {
    const links = [...text.matchAll(/https?:\/\/\S+/g)];
    const last = links[links.length - 1];
    // Only when the link is the very end of the text (alone, or appended after the words).
    if (last && last.index !== undefined && last.index + last[0].length === text.length) {
      const candidate = cleanUrl(last[0]);
      if (candidate) {
        url = candidate;
        text = text.slice(0, last.index).trim();
      }
    }
  }

  if (title && (title === text || title === url)) title = ""; // don't say the same thing twice

  const parts: string[] = [];
  if (title) parts.push(title);
  if (text) parts.push(text.split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n"));
  if (url) parts.push(url);
  if (parts.length === 0) return null;

  return { body: `${parts.join("\n\n")}\n\n`, ...(url ? { source: { url } } : {}) };
}
