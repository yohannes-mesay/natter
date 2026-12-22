/**
 * Undo and redo for a page. A textarea's own undo can't help here: it forgets everything as soon as
 * the app changes the text itself (ticking a box, continuing a list), and phones have no button for it.
 *
 * Typing is grouped the way you would expect: a burst of words is one step, a pause starts the next.
 */

const PAUSE_MS = 800;
const LONG_RUN = 30;
const MAX_STEPS = 200;

export interface Undoable {
  body: string;
}

export class History<T extends Undoable> {
  private past: T[] = [];
  private future: T[] = [];
  private lastAt = -Infinity;
  private growing: boolean | null = null;
  private run = 0;

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }

  /**
   * Call with the state that is about to be replaced.
   *  - "typing": may join the step before it
   *  - "step": always its own step (ticking a box, pasting a quote, opening the drawing board)
   *  - "same": belongs to the step that is already open (later strokes of the same drawing)
   */
  record(before: T, after: T, kind: "typing" | "step" | "same", now: number): void {
    this.future = [];
    if (kind === "same" && this.past.length) return;

    const delta = after.body.length - before.body.length;
    const grows = delta >= 0;
    const typed = after.body.length > before.body.length ? changedText(before.body, after.body) : "";
    const fresh =
      kind !== "typing" ||
      !this.past.length ||
      now - this.lastAt > PAUSE_MS ||
      grows !== this.growing ||
      Math.abs(delta) > 20 || // pasting, or wiping a selection
      (this.run >= LONG_RUN && /^\s/.test(typed)); // long run without a pause: break between words

    if (fresh) {
      this.past.push(before);
      if (this.past.length > MAX_STEPS) this.past.shift();
      this.run = 0;
    }
    this.run += Math.abs(delta);
    this.growing = grows;
    this.lastAt = kind === "typing" && Math.abs(delta) <= 20 ? now : -Infinity; // nothing joins onto a big step
  }

  undo(current: T): T | null {
    const back = this.past.pop();
    if (!back) return null;
    this.future.push(current);
    this.lastAt = -Infinity;
    return back;
  }

  redo(current: T): T | null {
    const forward = this.future.pop();
    if (!forward) return null;
    this.past.push(current);
    this.lastAt = -Infinity;
    return forward;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.lastAt = -Infinity;
    this.run = 0;
  }
}

/** Where two texts differ: the first and last changed position in `next`. */
export function changedRange(prev: string, next: string): { from: number; to: number } {
  const max = Math.min(prev.length, next.length);
  let from = 0;
  while (from < max && prev[from] === next[from]) from++;
  let tail = 0;
  while (tail < max - from && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return { from, to: next.length - tail };
}

function changedText(prev: string, next: string): string {
  const { from, to } = changedRange(prev, next);
  return next.slice(from, to);
}
