import { itemsBox, makeThumb, newInkId, wordsIn, type InkItem } from "./ink";
import type { DrawingBlock } from "./note";

/** Wraps a finished drawing for storage: what it covers, the words on it, and its tiny picture for lists. */
export function makeDrawing(id: string, items: InkItem[]): DrawingBlock {
  const box = itemsBox(items);
  return { type: "drawing", id, rev: newInkId(), box, text: wordsIn(items), thumb: makeThumb(items, box), items };
}
