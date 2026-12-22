import { changedRange } from "./history";

/**
 * Writing with the S-Pen straight onto the page (Samsung's "S Pen to text").
 *
 * When a sentence reaches the edge of the screen you carry on on the row below, and the recogniser
 * turns that row change into a line break. Every well-made pen app treats a new line as something you
 * ask for (Gboard's Enter stroke, Nebo's downward stroke, Apple's "write well below"), never as a side
 * effect of running out of room. So here, line breaks that arrive glued to freshly written words become
 * spaces, and a line break on its own (Enter, Samsung's toolbar, Natter's ↵ button) is left alone.
 */

export interface PenContext {
  /** The pen touched or hovered over the page a moment ago. */
  pen: boolean;
  /** What the browser said this change was ("insertText", "insertFromPaste", "insertLineBreak", …). */
  inputType?: string;
  /** The Enter key was pressed just now. */
  enter: boolean;
}

export interface PenFix {
  /** The written words as they should be. */
  text: string;
  /** Where they sit in the page. */
  from: number;
  /** End of what was written, in the page as it is before the fix. */
  to: number;
}

const NOT_WRITING = new Set(["insertFromPaste", "insertFromDrop", "insertFromYank", "insertLineBreak", "insertParagraph", "historyUndo", "historyRedo"]);

/**
 * Looks at one change to the page. If it is pen writing with line breaks that only mean "the row was
 * full", returns the corrected words; otherwise null (nothing to do).
 */
export function flowPenWriting(prev: string, next: string, ctx: PenContext): PenFix | null {
  if (!ctx.pen || ctx.enter || (ctx.inputType && NOT_WRITING.has(ctx.inputType))) return null;
  const { from, to } = changedRange(prev, next);
  const written = next.slice(from, to);
  if (!written.includes("\n") || !/\S/.test(written)) return null; // a line break on its own is a deliberate one

  const before = next.slice(0, from);
  const after = next.slice(to);
  let text = written;

  // A word broken at the edge with a hyphen joins up again: "exam-\nple" → "example".
  text = text.replace(/(\p{L})-[ \t]*\n\s*(\p{Ll})/gu, "$1$2");
  // Inside what was written: a row change is a space.
  text = text.replace(/(\S)[ \t]*\n[\n\s]*(?=\S)/g, "$1 ");

  // At the start: the new row continues the line before it.
  const lead = /^[ \t]*\n[\n \t]*(?=\S)/.exec(text);
  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  if (lead && lineBefore.trim()) {
    const rest = text.slice(lead[0].length);
    if (/\p{L}-$/u.test(before) && /^\p{Ll}/u.test(rest)) {
      // "exam-" on the line before, "ple" now: drop the hyphen too.
      return { text: rest, from: from - 1, to };
    }
    text = /\s$/.test(lineBefore) ? rest : ` ${rest}`;
  }

  // At the end: a row change before words that were already there (writing in the middle of a line).
  if (/\S[ \t]*\n[ \t]*$/.test(text) && /^[ \t]*\S/.test(after)) text = text.replace(/[ \t]*\n[ \t]*$/, " ");

  return text === written ? null : { text, from, to };
}
