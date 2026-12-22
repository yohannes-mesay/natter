"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buildPayload, type NotePayload, type NoteView } from "@/lib/note";
import { upsertNote } from "./notes-store";
import { knownVersion, onSaveResult, rememberNote, saveNote, sendBeforeLeaving, type SaveResult } from "./notes-sync";

export type EditorStatus = "idle" | "saving" | "saved" | "offline" | "locked" | "signed_out" | "error";

const SAVE_AFTER_MS = 900; // a short pause in typing
const SAVE_AT_LEAST_EVERY_MS = 8_000; // even while you keep typing

export const LAST_PAGE_KEY = "natter:lastPage";

type Extra = Partial<Pick<NotePayload, "kind" | "source">>;

export interface EditorInit {
  /** Present when editing a page that already exists. */
  note?: NoteView;
  /** Starting text for a brand-new page (e.g. a quote shared from another app). */
  body?: string;
  extra?: Extra;
}

/**
 * One page being written. Saves by itself, never loses words:
 * debounced while you type, forced every 8 s, and flushed when the app hides or locks.
 */
export function useNoteEditor(init: EditorInit = {}) {
  const [id, setId] = useState(() => {
    // Learn the page's version exactly once. Doing this on every render would overwrite newer versions with this stale one.
    if (init.note) rememberNote(init.note);
    return init.note?.id ?? crypto.randomUUID();
  });
  const [body, setBody] = useState(() => init.note?.payload?.body ?? init.body ?? "");
  const [status, setStatus] = useState<EditorStatus>("idle");
  const [notice, setNotice] = useState<string | null>(null);

  const idRef = useRef(id);
  const bodyRef = useRef(body);
  const dirty = useRef(Boolean(init.body && !init.note));
  const createdAt = useRef<string | null>(init.note?.createdAt ?? (init.body ? new Date().toISOString() : null));
  const startVersion = useRef(init.note?.version ?? 0);
  const extra = useRef<Extra>({ kind: init.note?.payload?.kind ?? init.extra?.kind, source: init.note?.payload?.source ?? init.extra?.source });
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const maxWait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const persist = useCallback(async (leaving = false) => {
    clearTimeout(debounce.current);
    clearTimeout(maxWait.current);
    maxWait.current = undefined;
    if (!dirty.current) return;

    const pageId = idRef.current;
    const text = bodyRef.current;
    const exists = knownVersion(pageId) !== undefined || startVersion.current > 0;
    if (!exists && !text.trim()) {
      dirty.current = false; // never create an empty page
      return;
    }
    dirty.current = false;

    const input = {
      id: pageId,
      baseVersion: knownVersion(pageId) ?? startVersion.current,
      payload: buildPayload(text, extra.current),
      createdAt: createdAt.current ?? new Date().toISOString(),
    };

    if (leaving) {
      await sendBeforeLeaving(input);
      return;
    }
    setStatus("saving");
    const result = await saveNote(input);
    if (idRef.current !== pageId && result.status !== "copied") return; // moved on to another page meanwhile
    applyResult(result, input);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function applyResult(result: SaveResult, input: { id: string; payload: NotePayload; createdAt: string }) {
    switch (result.status) {
      case "saved":
        setStatus(dirty.current ? "saving" : "saved");
        try {
          localStorage.setItem(LAST_PAGE_KEY, JSON.stringify({ id: input.id, at: Date.now() }));
        } catch {
          /* private mode */
        }
        upsertNote({
          id: input.id,
          version: result.version,
          createdAt: input.createdAt,
          updatedAt: new Date().toISOString(),
          deletedAt: null,
          payload: input.payload,
        });
        break;
      case "copied":
        // Another device changed this page first. Our words live on as a separate page.
        idRef.current = result.newId;
        setId(result.newId);
        setStatus("saved");
        setNotice("Another device changed this page, so your words were saved as a separate page.");
        break;
      case "queued":
        setStatus(result.reason === "offline" ? "offline" : result.reason === "locked" ? "locked" : result.reason === "signed_out" ? "signed_out" : "error");
        break;
    }
  }

  const onChange = useCallback(
    (text: string) => {
      bodyRef.current = text;
      setBody(text);
      dirty.current = true;
      createdAt.current ??= new Date().toISOString();
      setStatus((s) => (s === "saved" || s === "idle" ? "idle" : s));
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void persist(), SAVE_AFTER_MS);
      maxWait.current ??= setTimeout(() => void persist(), SAVE_AT_LEAST_EVERY_MS);
    },
    [persist],
  );

  // The outbox can deliver this page in the background (back online, or unlocked again).
  // When it does and nothing newer has been typed, say so instead of leaving "kept on this device" on screen.
  useEffect(
    () =>
      onSaveResult((savedId, result) => {
        if (savedId !== idRef.current || result.status !== "saved") return;
        setStatus((s) => (dirty.current ? s : "saved"));
        try {
          localStorage.setItem(LAST_PAGE_KEY, JSON.stringify({ id: savedId, at: Date.now() }));
        } catch {
          /* private mode */
        }
      }),
    [],
  );

  // Save the moment the app is hidden or closed.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") void persist(true);
    };
    const leave = () => void persist(true);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      clearTimeout(debounce.current);
      clearTimeout(maxWait.current);
      void persist(); // leaving this screen
    };
  }, [persist]);

  /** Starts a fresh blank page (after saving this one). */
  const newPage = useCallback(async () => {
    await persist();
    const fresh = crypto.randomUUID();
    idRef.current = fresh;
    setId(fresh);
    bodyRef.current = "";
    setBody("");
    dirty.current = false;
    createdAt.current = null;
    startVersion.current = 0;
    extra.current = {};
    setStatus("idle");
    setNotice(null);
  }, [persist]);

  /** Starts a fresh page that already holds some words (e.g. a quote shared from another app), and saves it. */
  const startPage = useCallback(
    async (text: string, more: Extra = {}) => {
      await persist();
      const fresh = crypto.randomUUID();
      idRef.current = fresh;
      setId(fresh);
      bodyRef.current = text;
      setBody(text);
      dirty.current = true;
      createdAt.current = new Date().toISOString();
      startVersion.current = 0;
      extra.current = more;
      setStatus("idle");
      setNotice(null);
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void persist(), SAVE_AFTER_MS);
    },
    [persist],
  );

  /** Opens an existing page in place (e.g. "continue your last page"). */
  const loadNote = useCallback(
    async (note: NoteView) => {
      await persist();
      rememberNote(note);
      idRef.current = note.id;
      setId(note.id);
      bodyRef.current = note.payload?.body ?? "";
      setBody(bodyRef.current);
      dirty.current = false;
      createdAt.current = note.createdAt;
      startVersion.current = note.version;
      extra.current = { kind: note.payload?.kind, source: note.payload?.source };
      setStatus("saved");
    },
    [persist],
  );

  return { id, body, status, notice, dismissNotice: () => setNotice(null), onChange, flush: persist, newPage, startPage, loadNote };
}

export function statusText(s: EditorStatus): { text: string; tone?: "warn" | "good" } {
  switch (s) {
    case "saving":
      return { text: "Saving…" };
    case "saved":
      return { text: "Saved", tone: "good" };
    case "offline":
      return { text: "Offline · kept on this device", tone: "warn" };
    case "locked":
      return { text: "Locked · kept on this device", tone: "warn" };
    case "signed_out":
      return { text: "Sign in to save", tone: "warn" };
    case "error":
      return { text: "Couldn't save · will retry", tone: "warn" };
    default:
      return { text: "" };
  }
}
