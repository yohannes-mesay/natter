"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/client/api";
import { promptFor, usePrefs } from "@/client/prefs";
import { takePendingShare } from "@/client/pwa";
import { useSession } from "@/client/SessionProvider";
import { LAST_PAGE_KEY, statusText, useNoteEditor, type EditorInit } from "@/client/useNoteEditor";
import type { NoteView } from "@/lib/note";
import { composeShare } from "@/lib/share";
import { AppFrame, TopBar, Toolbar } from "./Chrome";
import { LockScreen } from "./LockScreen";
import { PaperEditor, insertNewLine } from "./PaperEditor";

const CONTINUE_WINDOW_MS = 2 * 60 * 60 * 1000;

/** The home screen: a blank page, ready to write on. Works even while locked or offline. */
export function WriteView({ init }: { init?: EditorInit }) {
  const session = useSession();
  const prefs = usePrefs();
  const editor = useNoteEditor(init);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [typing, setTyping] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [last, setLast] = useState<{ id: string; at: number } | null>(null);
  const [today] = useState(() => new Date());

  // Save whatever is on the page before the lock closes.
  useEffect(() => session.onBeforeLock(() => editor.flush()), [session, editor.flush]); // eslint-disable-line react-hooks/exhaustive-deps

  // When the lock closes, the page that was on screen must disappear: start a clean page.
  const wasLocked = useRef(session.locked);
  useEffect(() => {
    if (session.locked && !wasLocked.current) void editor.newPage();
    if (!session.locked) setShowPin(false);
    wasLocked.current = session.locked;
  }, [session.locked]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Continue your last page": an opaque id kept on the device, never any words.
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(LAST_PAGE_KEY) ?? "null");
      if (raw?.id && Date.now() - raw.at < CONTINUE_WINDOW_MS) setLast(raw);
    } catch {
      /* nothing saved yet */
    }
  }, []);

  // Something was shared to Natter from another app: it becomes a new page, ready for your thoughts.
  useEffect(() => {
    void takePendingShare().then((item) => {
      const composed = item && composeShare(item);
      if (!composed) return;
      void editor.startPage(composed.body, composed.source ? { source: composed.source } : {}).then(() => {
        requestAnimationFrame(() => {
          const el = taRef.current;
          el?.focus();
          el?.setSelectionRange(composed.body.length, composed.body.length);
        });
      });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const continueLast = useCallback(async () => {
    if (!last) return;
    try {
      const note = await api<NoteView>("GET", `/api/notes/${last.id}`, { activity: true });
      await editor.loadNote(note);
      setLast(null);
      taRef.current?.focus();
    } catch {
      setToast("Couldn't open that page.");
      setLast(null);
    }
  }, [last, editor]);

  const pasteAsQuote = useCallback(async () => {
    let text = "";
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      setToast("Allow clipboard access to paste quotes.");
      return;
    }
    if (!text) {
      setToast("Nothing on the clipboard.");
      return;
    }
    const quoted = text.split(/\r?\n/).map((l) => `> ${l}`).join("\n");
    const el = taRef.current;
    const value = editor.body;
    const at = el?.selectionStart ?? value.length;
    const before = value.slice(0, at);
    const after = value.slice(el?.selectionEnd ?? at);
    const lead = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
    const next = `${before}${lead}${quoted}\n\n${after}`;
    editor.onChange(next);
    requestAnimationFrame(() => {
      const pos = (before + lead + quoted + "\n\n").length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  }, [editor]);

  const st = statusText(editor.status);
  const dateLabel = today.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const placeholder = prefs.prompts ? promptFor(today) : "Start writing…";

  return (
    <AppFrame typing={typing}>
      <TopBar status={st.text} tone={st.tone}>
        {dateLabel}
      </TopBar>

      {session.locked ? (
        <div className="banner" role="status">
          <span>Locked: your old pages are hidden. What you write is still saved.</span>
          <button type="button" className="btn small" onClick={() => setShowPin(true)}>
            Unlock
          </button>
        </div>
      ) : null}

      <PaperEditor
        value={editor.body}
        onChange={editor.onChange}
        onTypingChange={setTyping}
        placeholder={placeholder}
        autoFocus
        textareaRef={taRef}
      >
        {!session.locked && last && editor.body === "" ? (
          <button type="button" className="chip" onClick={() => void continueLast()}>
            ↩ Continue your last page
          </button>
        ) : null}
        {editor.notice ? (
          <p className="notice" role="status" onClick={editor.dismissNotice}>
            {editor.notice}
          </p>
        ) : null}
      </PaperEditor>

      <Toolbar
        current="write"
        onNew={() => void editor.newPage().then(() => taRef.current?.focus())}
        onQuote={() => void pasteAsQuote()}
        onNewLine={() => insertNewLine(taRef.current, editor.onChange)}
      />
      {toast ? <div className="toast" role="status">{toast}</div> : null}
      {showPin ? <LockScreen modal onClose={() => setShowPin(false)} /> : null}
    </AppFrame>
  );
}
