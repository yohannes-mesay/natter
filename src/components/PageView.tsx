"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailure, api } from "@/client/api";
import { removeNote } from "@/client/notes-store";
import { useSession } from "@/client/SessionProvider";
import { statusText, useNoteEditor } from "@/client/useNoteEditor";
import type { NoteView } from "@/lib/note";
import { AppFrame, TopBar, Toolbar } from "./Chrome";
import { Icon } from "./Icon";
import { LockScreen } from "./LockScreen";
import { PaperEditor, insertNewLine } from "./PaperEditor";

/** One existing page. Locked means this screen shows nothing but the PIN pad. */
export function PageView({ id }: { id: string }) {
  const { locked, unlockEpoch } = useSession();
  const [note, setNote] = useState<NoteView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");

  useEffect(() => {
    if (locked) {
      setNote(null); // the words leave memory while locked
      return;
    }
    let cancelled = false;
    setState("loading");
    api<NoteView>("GET", `/api/notes/${id}`, { activity: true })
      .then((n) => {
        if (cancelled) return;
        setNote(n);
        setState(n.payload ? "ready" : "error");
      })
      .catch((e) => {
        if (cancelled) return;
        setState(e instanceof ApiFailure && e.status === 404 ? "missing" : "error");
      });
    return () => {
      cancelled = true;
    };
  }, [id, locked, unlockEpoch]);

  if (locked) return <LockScreen />;

  if (state !== "ready" || !note) {
    return (
      <AppFrame>
        <TopBar status={state === "loading" ? "Opening…" : undefined}>Page</TopBar>
        <main className="sheet plain">
          {state === "missing" ? <p className="empty">That page isn&apos;t here any more.</p> : null}
          {state === "error" ? <p className="notice warn">This page couldn&apos;t be opened.</p> : null}
        </main>
        <Toolbar current="pages" />
      </AppFrame>
    );
  }
  return <OpenPage key={note.id} note={note} />;
}

function OpenPage({ note }: { note: NoteView }) {
  const router = useRouter();
  const session = useSession();
  const editor = useNoteEditor({ note });
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [typing, setTyping] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => session.onBeforeLock(() => editor.flush()), [session, editor.flush]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const trash = useCallback(async () => {
    await editor.flush();
    try {
      await api("DELETE", `/api/notes/${editor.id}`, { activity: true });
    } catch {
      setToast("Couldn't move it to the trash.");
      return;
    }
    removeNote(editor.id);
    // The list screen offers a few seconds to undo, using this opaque id (never any words).
    sessionStorage.setItem("natter:undo", JSON.stringify({ id: editor.id, at: Date.now() }));
    router.push("/pages");
  }, [editor, router]);

  const st = statusText(editor.status);
  const when = new Date(note.createdAt).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  return (
    <AppFrame typing={typing}>
      <TopBar status={st.text} tone={st.tone}>
        {when}
      </TopBar>
      <PaperEditor value={editor.body} onChange={editor.onChange} onTypingChange={setTyping} textareaRef={taRef}>
        {editor.notice ? (
          <p className="notice" role="status" onClick={editor.dismissNotice}>
            {editor.notice}
          </p>
        ) : null}
      </PaperEditor>
      <Toolbar
        current="pages"
        onNewLine={() => insertNewLine(taRef.current, editor.onChange)}
        extra={
          <button type="button" className="icon-btn" onClick={() => void trash()} aria-label="Move to trash" title="Move to trash">
            <Icon name="trash" />
          </button>
        }
      />
      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </AppFrame>
  );
}
