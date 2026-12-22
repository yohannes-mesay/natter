/**
 * A page is plain text. Two things in it are special, and both are still readable as plain text:
 *
 *   ☐ milk                     a to-do line (☑ when it's done)
 *   ![drawing](k3x9…)          the place of a drawing, on a line of its own
 *
 * Keeping the text plain means the phone keyboard, dictation, the S-Pen, search, copy and paste
 * and backups all work on it as they are.
 */

export const DRAWING_LINE = /^!\[drawing\]\(([a-z0-9]{1,24})\)$/;
export const drawingLine = (id: string) => `![drawing](${id})`;

// ───────────────────────── text and drawings, in order ─────────────────────────

export type Segment = { type: "text"; text: string } | { type: "drawing"; id: string };

/**
 * Splits a page into text / drawing / text / drawing / text. There is always a text part before and
 * after every drawing (possibly empty), so there is always somewhere to write.
 */
export function splitPage(body: string, isDrawing: (id: string) => boolean): Segment[] {
  const out: Segment[] = [];
  let lines: string[] = [];
  for (const line of body.split("\n")) {
    const id = DRAWING_LINE.exec(line)?.[1];
    if (id && isDrawing(id)) {
      out.push({ type: "text", text: lines.join("\n") }, { type: "drawing", id });
      lines = [];
    } else lines.push(line);
  }
  out.push({ type: "text", text: lines.join("\n") });
  return out;
}

export function joinPage(segments: Segment[]): string {
  return segments
    .filter((s) => s.type === "drawing" || s.text !== "")
    .map((s) => (s.type === "drawing" ? drawingLine(s.id) : s.text))
    .join("\n");
}

/** Puts a drawing into the text part `index`, where the cursor was. Words are never split mid-line. */
export function insertDrawing(segments: Segment[], index: number, caret: number, id: string): Segment[] {
  const target = segments[index];
  if (!target || target.type !== "text") return [...segments, { type: "drawing", id }, { type: "text", text: "" }];
  const { text } = target;
  const lineEnd = text.indexOf("\n", caret);
  const cut = text.slice(0, caret).endsWith("\n") || caret === 0 ? caret : lineEnd === -1 ? text.length : lineEnd;
  const before = text.slice(0, cut).replace(/\n$/, "");
  const after = text.slice(cut).replace(/^\n/, "");
  return [
    ...segments.slice(0, index),
    { type: "text", text: before },
    { type: "drawing", id },
    { type: "text", text: after },
    ...segments.slice(index + 1),
  ];
}

/** Takes a drawing out; the words around it join up again. */
export function removeDrawing(segments: Segment[], id: string): Segment[] {
  const i = segments.findIndex((s) => s.type === "drawing" && s.id === id);
  if (i === -1) return segments;
  const before = segments[i - 1];
  const after = segments[i + 1];
  const a = before?.type === "text" ? before.text : "";
  const b = after?.type === "text" ? after.text : "";
  return [...segments.slice(0, Math.max(0, i - 1)), { type: "text", text: a && b ? `${a}\n${b}` : a || b }, ...segments.slice(i + 2)];
}

/** Which text part a position in the page's text falls in, and where in that part. */
export function locate(segments: Segment[], offset: number): { index: number; caret: number } {
  let at = 0;
  let last = { index: 0, caret: 0 };
  let first = true;
  for (const [index, s] of segments.entries()) {
    if (s.type === "text" && s.text === "") {
      if (offset <= at) return { index, caret: 0 };
      last = { index, caret: 0 };
      continue; // an empty part isn't in the joined text
    }
    if (!first) at += 1; // the line break that joins the parts
    first = false;
    const length = s.type === "text" ? s.text.length : drawingLine(s.id).length;
    if (s.type === "text") {
      if (offset <= at + length) return { index, caret: Math.max(0, offset - at) };
      last = { index, caret: length };
    }
    at += length;
  }
  return last;
}

/** Every drawing id mentioned in the text, in order. */
export function drawingIds(body: string): string[] {
  return body.split("\n").flatMap((l) => DRAWING_LINE.exec(l)?.[1] ?? []);
}

/** The words alone, without the lines that stand for drawings. */
export function wordsOnly(body: string): string {
  return body.includes("![drawing](")
    ? body
        .split("\n")
        .filter((l) => !DRAWING_LINE.test(l))
        .join("\n")
    : body;
}

// ───────────────────────── lists that write themselves ─────────────────────────

export const OPEN = "☐";
export const DONE = "☑";

/** indent, marker, the rest of the line */
const ITEM = /^(\s*)(☐ |☑ |[-*•] |(\d{1,3})([.)]) |> )/;

export interface Edit {
  text: string;
  caret: number;
}

/**
 * Small helps while typing, worked out by comparing the text before and after a change. That makes
 * them work the same for every keyboard, for dictation and for the S-Pen:
 *
 *  - Enter at the end of a list item starts the next one; Enter on an empty item ends the list.
 *  - "[] " at the start of a line becomes a tick box.
 *  - Deleting the space after a tick box deletes the box too.
 */
export function assistTyping(prev: string, next: string, caret: number): Edit | null {
  const typed = next[caret - 1];
  const tail = next.slice(caret);

  if (typed === "\n" && next.length > prev.length && prev.endsWith(tail)) {
    const lineStart = next.lastIndexOf("\n", caret - 2) + 1;
    if (next.slice(0, lineStart) !== prev.slice(0, lineStart)) return null;
    if (count(next, "\n") !== count(prev, "\n") + 1) return null;
    const line = next.slice(lineStart, caret - 1);
    const m = ITEM.exec(line);
    if (!m) return null;
    const restOfLine = tail.split("\n", 1)[0]!;
    if (!line.slice(m[0].length).trim() && !restOfLine.trim()) {
      return { text: next.slice(0, lineStart) + tail, caret: lineStart }; // an empty item: the list is finished
    }
    const marker = m[3] ? `${Number(m[3]) + 1}${m[4]} ` : m[2] === "☑ " ? "☐ " : m[2]!;
    const insert = m[1]! + marker;
    return { text: next.slice(0, caret) + insert + tail, caret: caret + insert.length };
  }

  if (typed === " " && next.length === prev.length + 1) {
    const lineStart = next.lastIndexOf("\n", caret - 1) + 1;
    const m = /^(\s*)(?:[-*] )?\[([ xX]?)\] $/.exec(next.slice(lineStart, caret));
    if (!m) return null;
    const box = `${m[1]}${m[2]?.trim() ? DONE : OPEN} `;
    return { text: next.slice(0, lineStart) + box + tail, caret: lineStart + box.length };
  }

  if (next.length === prev.length - 1 && prev[caret] === " " && (typed === OPEN || typed === DONE)) {
    const lineStart = next.lastIndexOf("\n", caret - 1) + 1;
    if (next.slice(lineStart, caret - 1).trim()) return null; // a box in the middle of a sentence is just text
    return { text: next.slice(0, caret - 1) + tail, caret: caret - 1 };
  }
  return null;
}

const count = (s: string, ch: string) => s.split(ch).length - 1;

/** The "List" button: gives the selected lines tick boxes, or takes them away if they all have one. */
export function toggleBoxes(text: string, start: number, end: number): { text: string; start: number; end: number } {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const stop = text.indexOf("\n", Math.max(end, from));
  const to = stop === -1 ? text.length : stop;
  const lines = text.slice(from, to).split("\n");
  const boxed = /^(\s*)[☐☑] ?/;
  const meaningful = lines.filter((l) => l.trim());
  const remove = meaningful.length > 0 && meaningful.every((l) => boxed.test(l));

  let firstShift = 0;
  let shift = 0;
  const changed = lines.map((l, i) => {
    let next = l;
    if (remove) next = l.replace(boxed, "$1");
    else if (!boxed.test(l) && (l.trim() || lines.length === 1)) next = l.replace(/^(\s*)(?:[-*•] )?/, `$1${OPEN} `);
    if (i === 0) firstShift = next.length - l.length;
    shift += next.length - l.length;
    return next;
  });
  return {
    text: text.slice(0, from) + changed.join("\n") + text.slice(to),
    start: Math.max(from, start + firstShift),
    end: Math.max(from, end + shift),
  };
}

/** Ticks or unticks the box on one line. */
export function tickLine(text: string, line: number): string {
  const lines = text.split("\n");
  const l = lines[line];
  if (l === undefined) return text;
  lines[line] = l.replace(/^(\s*)([☐☑])/, (_, indent: string, box: string) => indent + (box === OPEN ? DONE : OPEN));
  return lines.join("\n");
}

export function countBoxes(body: string): { open: number; done: number } {
  let open = 0;
  let done = 0;
  for (const m of body.matchAll(/^\s*([☐☑])/gm)) m[1] === OPEN ? open++ : done++;
  return { open, done };
}

// ───────────────────────── what each line looks like ─────────────────────────

export type LineKind = "text" | "open" | "done" | "bullet" | "quote" | "heading";
export type Token = { type: "text" | "tag" | "marker"; text: string } | { type: "link"; text: string; href: string };

const INLINE = /(https?:\/\/[^\s<>"]+)|((?<=^|\s)#[\p{L}\p{N}_-]{1,48})/gu;

/**
 * Splits one line into styled pieces. The pieces always add up to exactly the original characters,
 * because the styled copy sits on top of the real text field and has to match it letter for letter.
 */
export function styleLine(line: string): { kind: LineKind; tokens: Token[] } {
  const m = /^(\s*)(☐ ?|☑ ?|[-*•] |> ?|#{1,3} )/.exec(line);
  const tokens: Token[] = [];
  let kind: LineKind = "text";
  let rest = line;
  if (m) {
    if (m[1]) tokens.push({ type: "text", text: m[1] });
    tokens.push({ type: "marker", text: m[2]! });
    rest = line.slice(m[0].length);
    const ch = m[2]![0];
    kind = ch === OPEN ? "open" : ch === DONE ? "done" : ch === ">" ? "quote" : ch === "#" ? "heading" : "bullet";
  }
  let at = 0;
  for (const hit of rest.matchAll(INLINE)) {
    let text = hit[0];
    if (hit[1]) text = text.replace(/[.,;:!?)\]}'"”’]+$/, ""); // punctuation after a link belongs to the sentence
    if (hit.index > at) tokens.push({ type: "text", text: rest.slice(at, hit.index) });
    tokens.push(hit[1] ? { type: "link", text, href: text } : { type: "tag", text });
    at = hit.index + text.length;
  }
  if (at < rest.length) tokens.push({ type: "text", text: rest.slice(at) });
  return { kind, tokens };
}

// ───────────────────────── leaving the app ─────────────────────────

/** Tick boxes in the form other Markdown apps understand. */
export function toMarkdown(body: string): string {
  return body.replace(/^(\s*)([☐☑]) ?/gm, (_, indent: string, box: string) => `${indent}- [${box === OPEN ? " " : "x"}] `);
}

/** The reverse, for text that comes in from elsewhere. */
export function fromMarkdown(body: string): string {
  return body.replace(/^(\s*)[-*] \[([ xX])\] /gm, (_, indent: string, x: string) => `${indent}${x.trim() ? DONE : OPEN} `);
}
