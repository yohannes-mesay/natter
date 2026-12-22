"use client";

import Link from "next/link";
import MiniSearch from "minisearch";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/client/api";
import { loadNotes, useNotes } from "@/client/notes-store";
import { useSession } from "@/client/SessionProvider";
import { snippet, type NoteView } from "@/lib/note";
import { AppFrame, TopBar, Toolbar } from "./Chrome";
import { Icon } from "./Icon";
import { LockScreen } from "./LockScreen";

function monthLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}
function dayLabel(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} · ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** Every page, newest first, with instant search. Searching happens here, on your device, over decrypted text in memory. */
export function PagesView() {
  const { locked, unlockEpoch } = useSession();
  const notes = useNotes();
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [undo, setUndo] = useState<string | null>(null);

  useEffect(() => {
    if (!locked) void loadNotes();
  }, [locked, unlockEpoch]);

  // A page was just moved to the trash on the previous screen: offer a few seconds to undo it.
  useEffect(() => {
    try {
      const raw = JSON.parse(sessionStorage.getItem("natter:undo") ?? "null");
      sessionStorage.removeItem("natter:undo");
      if (raw?.id && Date.now() - raw.at < 10_000) {
        setUndo(raw.id);
        const t = setTimeout(() => setUndo(null), 8000);
        return () => clearTimeout(t);
      }
    } catch {
      /* nothing to undo */
    }
  }, []);

  const restore = async () => {
    if (!undo) return;
    await api("POST", `/api/notes/${undo}/restore`, { activity: true }).catch(() => undefined);
    setUndo(null);
    void loadNotes(true);
  };

  const readable = useMemo(() => notes.items.filter((n) => n.payload), [notes.items]);

  const index = useMemo(() => {
    const ms = new MiniSearch<{ id: string; title: string; body: string; tags: string }>({
      fields: ["title", "body", "tags"],
      storeFields: ["id"],
      searchOptions: { prefix: true, fuzzy: 0.15, boost: { title: 2, tags: 1.5 } },
    });
    ms.addAll(readable.map((n) => ({ id: n.id, title: n.payload!.title, body: n.payload!.body, tags: n.payload!.tags.join(" ") })));
    return ms;
  }, [readable]);

  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of readable) for (const t of n.payload!.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  }, [readable]);

  const visible: NoteView[] = useMemo(() => {
    let list = readable;
    if (query.trim()) {
      const hits = new Set(index.search(query).map((h) => h.id));
      list = list.filter((n) => hits.has(n.id));
      const rank = new Map(index.search(query).map((h, i) => [h.id, i]));
      list = [...list].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    }
    if (tag) list = list.filter((n) => n.payload!.tags.includes(tag));
    return list;
  }, [readable, index, query, tag]);

  if (locked) return <LockScreen />;

  const searching = Boolean(query.trim() || tag);
  const groups: { month: string; items: NoteView[] }[] = [];
  if (!query.trim()) {
    for (const n of visible) {
      const m = monthLabel(n.createdAt);
      const g = groups[groups.length - 1];
      if (g && g.month === m) g.items.push(n);
      else groups.push({ month: m, items: [n] });
    }
  }

  const randomPage = () => {
    if (!readable.length) return;
    const pick = readable[Math.floor(Math.random() * readable.length)]!;
    window.location.assign(`/pages/${pick.id}`);
  };

  return (
    <AppFrame>
      <TopBar status={notes.status === "loading" ? "Loading…" : undefined}>Pages</TopBar>
      <div className="listwrap">
        <div className="search">
          <input
            className="input"
            type="search"
            inputMode="search"
            placeholder="Search your pages"
            aria-label="Search your pages"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
          />
          {topTags.length ? (
            <div className="chips" role="group" aria-label="Filter by tag">
              {topTags.map(([t, n]) => (
                <button key={t} type="button" className="chip" aria-pressed={tag === t} onClick={() => setTag(tag === t ? null : t)}>
                  #{t} · {n}
                </button>
              ))}
              {readable.length > 1 ? (
                <button type="button" className="chip" onClick={randomPage} title="Open a random old page">
                  <Icon name="shuffle" width={14} height={14} className="inline-icon" /> Random page
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {notes.status === "error" ? <p className="notice warn">Couldn&apos;t load your pages. Check your connection.</p> : null}

        {query.trim() || tag ? (
          visible.length ? (
            visible.map((n) => <PageRow key={n.id} n={n} />)
          ) : (
            <p className="empty">Nothing matches{query.trim() ? ` “${query.trim()}”` : ""}.</p>
          )
        ) : groups.length ? (
          groups.map((g) => (
            <section key={g.month}>
              <h2 className="month">{g.month}</h2>
              {g.items.map((n) => (
                <PageRow key={n.id} n={n} />
              ))}
            </section>
          ))
        ) : notes.status === "ready" ? (
          <p className="empty">No pages yet.<br />Your first one is waiting on the home screen.</p>
        ) : null}

        {!searching && notes.items.some((n) => n.error) ? (
          <p className="notice warn">Some pages couldn&apos;t be decrypted. Check that NOTES_KEYS is the key they were written with.</p>
        ) : null}
      </div>
      {undo ? (
        <div className="toast" role="status">
          Moved to the trash.{" "}
          <button type="button" className="btn small" onClick={() => void restore()}>
            Undo
          </button>
        </div>
      ) : null}
      <Toolbar current="pages" />
    </AppFrame>
  );
}

function PageRow({ n }: { n: NoteView }) {
  const p = n.payload!;
  return (
    <Link href={`/pages/${n.id}`} className="item">
      <span className="when">
        {dayLabel(n.createdAt)}
        {p.kind === "reading" ? " · reading" : ""}
      </span>
      <span className="title">{p.title || "Untitled page"}</span>
      <span className="snip">{snippet(p)}</span>
    </Link>
  );
}
