"use client";

import { useSyncExternalStore } from "react";

export interface Prefs {
  theme: "system" | "light" | "dark";
  /** Ruled lines on the page, like a notebook. */
  ruled: boolean;
  /**
   * Off by default: Chrome's optional "Enhanced spellcheck" sends what you type to Google.
   * Turn on if you'd rather have red squiggles.
   */
  spellcheck: boolean;
  /** A gentle line of text on blank pages. Off by default; some people want a blank page. */
  prompts: boolean;
  /**
   * Writing with the S-Pen: when a sentence reaches the edge and you carry on on the next row, it stays
   * one line instead of getting a line break. A new line is something you ask for (↵ or Enter).
   */
  penFlow: boolean;
}

const DEFAULTS: Prefs = { theme: "system", ruled: true, spellcheck: false, prompts: false, penFlow: true };
const KEY = "natter:prefs";

let cache: Prefs = DEFAULTS;
let loaded = false;
const listeners = new Set<() => void>();

function read(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

function ensureLoaded() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  cache = read();
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      cache = read();
      applyTheme(cache);
      listeners.forEach((l) => l());
    }
  });
}

function applyTheme(p: Prefs) {
  const el = document.documentElement;
  if (p.theme === "system") delete el.dataset.theme;
  else el.dataset.theme = p.theme;
}

export function setPrefs(patch: Partial<Prefs>) {
  ensureLoaded();
  cache = { ...cache, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* private mode: keep it for this visit only */
  }
  applyTheme(cache);
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  ensureLoaded();
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    subscribe,
    () => {
      ensureLoaded();
      return cache;
    },
    () => DEFAULTS,
  );
}

const PROMPTS = [
  "What's on your mind right now?",
  "What did you notice today that you'd usually miss?",
  "What are you avoiding, and why?",
  "What did you learn recently that changed how you think?",
  "What would make tomorrow a good day?",
  "Something you read that you can't stop thinking about…",
  "What are you grateful for that you've been taking for granted?",
  "What did you do well today, however small?",
  "What's an idea you keep coming back to?",
  "If you could tell your younger self one thing…",
  "What is draining you, and what is feeding you?",
  "What are you curious about lately?",
  "What do you want to remember about this season of life?",
];

export function promptFor(date: Date): string {
  const day = Math.floor(date.getTime() / 86_400_000);
  return PROMPTS[day % PROMPTS.length]!;
}
