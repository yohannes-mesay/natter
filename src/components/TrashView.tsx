"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/client/api";
import { loadNotes } from "@/client/notes-store";
import { useSession } from "@/client/SessionProvider";
import { snippet, type NoteView } from "@/lib/note";
import { AppFrame, TopBar, Toolbar } from "./Chrome";
import { Icon } from "./Icon";
import { LockScreen } from "./LockScreen";

export function TrashView() {
  const { locked, unlockEpoch } = useSession();
  const [items, setItems] = useState<NoteView[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ items: NoteView[] }>("GET", "/api/notes?trash=1&limit=200", { activity: true });
      setItems(res.items.filter((n) => n.payload));
    } catch {
      setItems([]);
    }
  }, []);

  useEffect(() => {
    if (locked) setItems(null);
    else void load();
  }, [locked, unlockEpoch, load]);

  if (locked) return <LockScreen />;

  const restore = async (id: string) => {
    await api("POST", `/api/notes/${id}/restore`, { activity: true }).catch(() => undefined);
    setItems((cur) => cur?.filter((n) => n.id !== id) ?? null);
    void loadNotes(true);
  };

  return (
    <AppFrame>
      <TopBar>Trash</TopBar>
      <div className="listwrap">
        <p className="notice">Pages here are deleted for good after 30 days.</p>
        {items === null ? null : items.length === 0 ? (
          <p className="empty">The trash is empty.</p>
        ) : (
          items.map((n) => (
            <div key={n.id} className="item">
              <span className="when">Deleted {new Date(n.deletedAt ?? n.updatedAt).toLocaleDateString()}</span>
              <span className="title">{n.payload!.title || "Untitled page"}</span>
              <span className="snip">{snippet(n.payload!)}</span>
              <button type="button" className="btn small" onClick={() => void restore(n.id)}>
                <Icon name="restore" width={16} height={16} /> Restore
              </button>
            </div>
          ))
        )}
        <p>
          <Link href="/settings" className="btn quiet">
            Back to settings
          </Link>
        </p>
      </div>
      <Toolbar current="none" />
    </AppFrame>
  );
}
