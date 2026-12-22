import type { Box, InkItem } from "./ink";
import { wordsOnly } from "./page";

/** One drawing. The page's text says where it sits (see lib/page.ts); this says what it is. */
export interface DrawingBlock {
  type: "drawing";
  id: string;
  /** Changes whenever the drawing does, so only drawings that really changed are sent. */
  rev: string;
  /** The part of the endless canvas that has something on it. */
  box: Box;
  /** Words typed on the drawing, so search finds it. */
  text: string;
  /** A tiny version for lists: one SVG path in a 120 × 90 frame. */
  thumb: string;
  /** The drawing itself. Left out of lists, and out of saves where it hasn't changed. */
  items?: InkItem[];
}

/**
 * The plaintext shape of a page, shared by the browser and the server.
 * On the server this is JSON-encoded and encrypted (the drawings' `items` in a column of their own,
 * so that listing pages never has to load them).
 */
export interface NotePayload {
  v: 1;
  title: string;
  body: string;
  tags: string[];
  kind: "note" | "reading";
  source?: { url?: string; title?: string };
  /** Kept at the top of the list. */
  pinned?: true;
  blocks?: DrawingBlock[];
}

export const MAX_BODY_CHARS = 200_000;

/** What the server returns for a page (already decrypted for its owner). */
export interface NoteView {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  payload: NotePayload | null;
  /** Set instead of `payload` if this one page could not be decrypted. */
  error?: "undecryptable";
}

const LINE_MARKERS = /^\s*(?:(?:#{1,6}|>|[-*+•]|\d{1,3}[.)]|[☐☑]|\[[ xX]?\])\s+)+/;
const ONLY_MARKER = /^\s*(?:#{1,6}|>|[-*+•☐☑])\s*$/;
const IS_ITEM = /^\s*(?:[-*+•☐☑]|\d{1,3}[.)])\s/;
const ONLY_TAGS = /^(?:#[\p{L}\p{N}_-]+\s*)+$/u;
const TITLE_MAX = 80;

/** A line as you'd read it aloud: no bullets, tick boxes, quote marks or heading signs. */
export function cleanLine(line: string): string {
  return ONLY_MARKER.test(line) ? "" : line.replace(LINE_MARKERS, "").trim();
}

/** First meaningful line as the page's title. A line of only #tags is skipped if there's anything better. */
export function deriveTitle(body: string): string {
  let fallback = "";
  for (const raw of wordsOnly(body).split("\n")) {
    const line = cleanLine(raw);
    if (!line) continue;
    const title = line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
    if (!ONLY_TAGS.test(line)) return title;
    fallback ||= title;
  }
  return fallback;
}

/** #tags typed inline. A "#" followed by a space (a markdown heading) is not a tag. */
export function extractTags(body: string): string[] {
  const found = new Set<string>();
  for (const m of body.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{1,48})/gu)) {
    found.add(m[1]!.toLowerCase());
    if (found.size >= 30) break;
  }
  return [...found];
}

/** A line that is only a link is treated as the page's source. */
export function extractSource(body: string): { url: string } | undefined {
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (/^https?:\/\/\S+$/i.test(t) && t.length <= 2000) return { url: t };
  }
  return undefined;
}

export type PayloadExtra = Partial<Pick<NotePayload, "kind" | "source" | "blocks" | "pinned">>;

export function buildPayload(body: string, extra?: PayloadExtra): NotePayload {
  const source = extra?.source ?? extractSource(body);
  const blocks = extra?.blocks ?? [];
  const payload: NotePayload = {
    v: 1,
    // A page that is only a drawing is named after the first words on it.
    title: deriveTitle(body) || deriveTitle(blocks.map((b) => b.text.split(" · ")[0]).join("\n")) || (blocks.length ? "Drawing" : ""),
    body,
    tags: extractTags(body),
    kind: extra?.kind ?? (source ? "reading" : "note"),
  };
  if (source) payload.source = source;
  if (extra?.pinned) payload.pinned = true;
  if (blocks.length) payload.blocks = blocks;
  return payload;
}

/** What identifies the drawings on a page: same ids and revisions means same drawings. */
export const drawingsKey = (blocks: DrawingBlock[] | undefined): string => (blocks ?? []).map((b) => `${b.id}:${b.rev}`).join(",");

/** The page as one line of readable text, without its title. */
function afterTitle(payload: Pick<NotePayload, "body" | "title">): string {
  const lines = wordsOnly(payload.body)
    .split("\n")
    .map((raw) => ({ text: cleanLine(raw), item: IS_ITEM.test(raw) }))
    .filter((l) => l.text);
  const t = lines.findIndex((l) => l.text === payload.title || l.text.startsWith(payload.title.replace(/…$/, "")));
  const rest = t === -1 ? lines : lines.slice(t + 1);
  // A very long first line: carry on from where the title was cut.
  if (t !== -1 && lines[t]!.text.length > TITLE_MAX) rest.unshift({ text: `…${lines[t]!.text.slice(TITLE_MAX - 1).trimStart()}`, item: false });
  let out = "";
  rest.forEach((l, i) => {
    out += i === 0 ? l.text : `${l.item || rest[i - 1]!.item ? " · " : " "}${l.text}`;
  });
  return out;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A short preview for lists. Empty when the title already says it all. */
export function snippet(payload: Pick<NotePayload, "body" | "title">, max = 140): string {
  return cut(afterTitle(payload), max);
}

export interface Piece {
  text: string;
  hit: boolean;
}

/** Splits text into matching and other pieces, for highlighting search results. */
export function highlight(text: string, terms: string[]): Piece[] {
  const words = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!words.length || !text) return text ? [{ text, hit: false }] : [];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  return text
    .split(re)
    .filter(Boolean)
    .map((part) => ({ text: part, hit: words.some((w) => w.toLowerCase() === part.toLowerCase()) }));
}

/** The part of a page around the first matching word, so you can see why it was found. */
export function excerpt(payload: Pick<NotePayload, "body" | "title" | "blocks">, terms: string[], max = 140): Piece[] {
  const drawn = (payload.blocks ?? []).map((b) => b.text).filter(Boolean).join(" · ");
  const full = [afterTitle(payload), drawn].filter(Boolean).join(" · ");
  const lower = full.toLowerCase();
  const first = Math.min(...terms.filter(Boolean).map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0));
  if (!Number.isFinite(first) || full.length <= max) return highlight(cut(full, max), terms);
  let from = Math.max(0, first - 40);
  if (from > 0) from = full.indexOf(" ", from) + 1 || from; // start at a whole word
  if (from > first) from = first;
  return highlight(`${from > 0 ? "…" : ""}${cut(full.slice(from), max)}`, terms);
}
