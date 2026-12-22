"use client";

import Link from "next/link";
import { usePenInUse } from "@/client/pen";
import { useSession } from "@/client/SessionProvider";
import { Icon } from "./Icon";

/** The page frame. While you type, the surrounding controls fade so only your words remain. */
export function AppFrame({ typing = false, children }: { typing?: boolean; children: React.ReactNode }) {
  return (
    <div className="app" data-typing={typing ? "true" : "false"}>
      {children}
    </div>
  );
}

export function TopBar({ children, status, tone }: { children?: React.ReactNode; status?: string; tone?: "warn" | "good" }) {
  return (
    <header className="topbar">
      <div className="grow date">{children}</div>
      {status ? (
        <span className="status" data-tone={tone} role="status" aria-live="polite">
          {status}
        </span>
      ) : null}
      <Link href="/settings" className="icon-btn" aria-label="Settings" title="Settings">
        <Icon name="sliders" />
      </Link>
    </header>
  );
}

export function Toolbar({
  current,
  onNew,
  onQuote,
  onNewLine,
  extra,
}: {
  current: "write" | "pages" | "none";
  onNew?: () => void;
  onQuote?: () => void;
  /** Shown while you're writing with the pen: the deliberate way to start a new line. */
  onNewLine?: () => void;
  extra?: React.ReactNode;
}) {
  const { lockNow } = useSession();
  const pen = usePenInUse();
  return (
    <nav className="toolbar" aria-label="Notebook">
      <div>
        {onNew ? (
          <button type="button" className="icon-btn" onClick={onNew} aria-label="New page" title="New page">
            <Icon name="plus" />
          </button>
        ) : (
          <Link href="/" className="icon-btn" aria-label="Write" title="Write" aria-current={current === "write" ? "page" : undefined}>
            <Icon name="plus" />
          </Link>
        )}
        <Link href="/pages" className="icon-btn" aria-label="Pages" title="Pages" aria-current={current === "pages" ? "page" : undefined}>
          <Icon name="pages" />
        </Link>
        {onNewLine && pen ? (
          <button
            type="button"
            className="icon-btn"
            // Keep the cursor (and Samsung's handwriting) where it is.
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onNewLine}
            aria-label="New line"
            title="New line"
          >
            <Icon name="enter" />
          </button>
        ) : null}
        {onQuote ? (
          <button type="button" className="icon-btn" onClick={onQuote} aria-label="Paste as quote" title="Paste as quote">
            <Icon name="quote" />
          </button>
        ) : null}
        {extra}
        <button type="button" className="icon-btn" onClick={() => void lockNow()} aria-label="Lock now" title="Lock now">
          <Icon name="lock" />
        </button>
      </div>
    </nav>
  );
}
