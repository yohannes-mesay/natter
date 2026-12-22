"use client";

import { useSyncExternalStore } from "react";

/**
 * Notices when the S-Pen is in use: it touching or hovering over the page (Chrome reports both as
 * pointer events of type "pen"). Nothing is recorded except the time.
 */

let lastPen = 0;
let lastEnter = 0;
let installed = false;
const listeners = new Set<() => void>();
let recent = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const SHOW_FOR_MS = 2 * 60 * 1000; // the ↵ button stays this long after the pen was last used

function setRecent(on: boolean) {
  if (on === recent) return;
  recent = on;
  listeners.forEach((l) => l());
}

function sawPen() {
  lastPen = Date.now();
  setRecent(true);
  clearTimeout(timer);
  timer = setTimeout(() => setRecent(false), SHOW_FOR_MS);
}

export function watchPen(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const onPointer = (e: PointerEvent) => {
    if (e.pointerType === "pen") sawPen();
  };
  for (const type of ["pointerdown", "pointermove", "pointerover"] as const) document.addEventListener(type, onPointer, { capture: true, passive: true });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") lastEnter = Date.now();
    },
    { capture: true, passive: true },
  );
}

/** The pen was on or over the page in the last `ms` milliseconds. */
export const penWithin = (ms: number) => Date.now() - lastPen < ms;
/** Enter was pressed a moment ago, so a new line now is deliberate. */
export const enterJustPressed = () => Date.now() - lastEnter < 400;

/** True for a couple of minutes after the pen was last used. */
export function usePenInUse(): boolean {
  return useSyncExternalStore(
    (l) => {
      watchPen();
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => recent,
    () => false,
  );
}
