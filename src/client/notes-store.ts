"use client";

import { useSyncExternalStore } from "react";
import type { NoteView } from "@/lib/note";
import { api } from "./api";

/**
 * The decrypted page list, held in memory only while the app is unlocked.
 * Nothing here is ever written to disk, and it is wiped the moment the app locks.
 */

export interface NotesState {
  items: NoteView[];
  status: "idle" | "loading" | "ready" | "error";
}

const EMPTY: NotesState = { items: [], status: "idle" };
let state: NotesState = EMPTY;
const listeners = new Set<() => void>();
let generation = 0; // lets a wipe cancel a load that is still in flight

function set(next: NotesState) {
  state = next;
  listeners.forEach((l) => l());
}

export function useNotes(): NotesState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
    () => EMPTY,
  );
}

const byNewest = (a: NoteView, b: NoteView) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1);

export async function loadNotes(force = false): Promise<void> {
  if (state.status === "loading" || (state.status === "ready" && !force)) return;
  const mine = ++generation;
  set({ items: force ? state.items : [], status: "loading" });
  try {
    const all: NoteView[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: NoteView[]; nextCursor: string | null } = await api("GET", `/api/notes?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (mine !== generation) return; // wiped while loading
      all.push(...page.items);
      cursor = page.nextCursor;
      set({ items: [...all], status: cursor ? "loading" : "ready" });
    } while (cursor);
  } catch {
    if (mine === generation) set({ items: state.items, status: "error" });
  }
}

/** Forget every decrypted page (called on lock and sign-out). */
export function clearNotes() {
  generation++;
  set(EMPTY);
}

/** Keep the list in step with a save that just happened, without reloading everything. */
export function upsertNote(view: NoteView) {
  if (state.status !== "ready" && state.status !== "loading") return;
  const rest = state.items.filter((n) => n.id !== view.id);
  set({ ...state, items: [...rest, view].sort(byNewest) });
}

export function removeNote(id: string) {
  set({ ...state, items: state.items.filter((n) => n.id !== id) });
}
