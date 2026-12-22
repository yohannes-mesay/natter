"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { usePrefs } from "@/client/prefs";

/**
 * The page. A plain text area on purpose: the phone keyboard, the S-Pen's "write in a text box",
 * dictation and paste all work with ordinary text fields, and nothing fancy can get in the way
 * of getting words down.
 */
export function PaperEditor({
  value,
  onChange,
  onTypingChange,
  placeholder,
  autoFocus,
  textareaRef,
  children,
}: {
  value: string;
  onChange: (text: string) => void;
  onTypingChange?: (typing: boolean) => void;
  placeholder?: string;
  autoFocus?: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Extra things shown above the text (e.g. the "continue" chip). */
  children?: React.ReactNode;
}) {
  const prefs = usePrefs();
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Grow with the text so the whole page scrolls like paper, not a box inside a box.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, textareaRef]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      onChange(e.target.value);
      onTypingChange?.(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => onTypingChange?.(false), 2500);
    },
    [onChange, onTypingChange],
  );

  return (
    <main
      className={`sheet${prefs.ruled ? " ruled" : ""}`}
      onPointerDown={(e) => {
        // Tapping anywhere on the sheet puts the cursor in the page, like touching the paper.
        if (e.target === e.currentTarget) setTimeout(() => textareaRef.current?.focus(), 0);
        onTypingChange?.(false);
      }}
    >
      {children}
      <textarea
        ref={textareaRef}
        className="editor"
        value={value}
        onChange={handleChange}
        onBlur={() => onTypingChange?.(false)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        spellCheck={prefs.spellcheck}
        autoComplete="off"
        autoCapitalize="sentences"
        aria-label="Page"
        // Ask browser extensions (grammar checkers, password managers) to leave this text alone.
        data-gramm="false"
        data-gramm_editor="false"
        data-enable-grammarly="false"
        data-lt-active="false"
        data-1p-ignore="true"
        data-lpignore="true"
        data-bwignore="true"
        data-form-type="other"
      />
    </main>
  );
}
