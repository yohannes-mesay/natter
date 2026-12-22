"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { enterJustPressed, penWithin, watchPen } from "@/client/pen";
import { usePrefs } from "@/client/prefs";
import { flowPenWriting, type PenFix } from "@/lib/pen";

const PEN_RECENT_MS = 30_000;

/**
 * Replaces part of the text the way typing would, so the browser's own undo can take it back.
 * Falls back to setting the text directly if the browser won't.
 */
function replaceRange(el: HTMLTextAreaElement, from: number, to: number, text: string, fallback: (value: string) => void) {
  const fromEnd = el.value.length - el.selectionEnd;
  el.setSelectionRange(from, to);
  let done = false;
  try {
    done = document.execCommand("insertText", false, text);
  } catch {
    done = false;
  }
  if (!done) fallback(el.value.slice(0, from) + text + el.value.slice(to));
  const caret = Math.max(0, el.value.length - fromEnd);
  el.setSelectionRange(caret, caret);
}

/** Puts a line break where the cursor is (the ↵ button). Undoable like typing. */
export function insertNewLine(el: HTMLTextAreaElement | null, fallback: (value: string) => void) {
  if (!el) return;
  const { selectionStart: a, selectionEnd: b } = el;
  if (document.activeElement !== el) el.focus({ preventScroll: true });
  replaceRange(el, a, b, "\n", fallback);
  el.setSelectionRange(a + 1, a + 1);
}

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
  const lastInputType = useRef<string | undefined>(undefined);
  const beforeComposition = useRef<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const penFlow = useRef(prefs.penFlow);
  penFlow.current = prefs.penFlow;

  useEffect(() => watchPen(), []);

  // Grow with the text so the whole page scrolls like paper, not a box inside a box. Chrome can do this by
  // itself (field-sizing); elsewhere it's measured, keeping the page exactly where it was meanwhile.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || CSS.supports?.("field-sizing", "content")) return;
    const y = window.scrollY;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (window.scrollY !== y) window.scrollTo({ top: y });
  }, [value, textareaRef]);

  /** Pen writing that ran onto the next row: keep it one line (one undo step, like any edit). */
  const flow = useCallback(
    (prev: string, next: string, inputType: string | undefined) => {
      if (!penFlow.current) return;
      const fix: PenFix | null = flowPenWriting(prev, next, { pen: penWithin(PEN_RECENT_MS), enter: enterJustPressed(), inputType });
      if (!fix) return;
      // After the browser and React have finished with this change.
      setTimeout(() => {
        const el = textareaRef.current;
        if (!el || el.value !== next) return; // more was written meanwhile; leave it
        replaceRange(el, fix.from, fix.to, fix.text, onChange);
      }, 0);
    },
    [onChange, textareaRef],
  );

  // What kind of change each one is (typing, pasting, Enter…), and handwriting that arrives in one go.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const onBefore = (e: InputEvent) => {
      lastInputType.current = e.inputType;
    };
    const onStart = () => {
      beforeComposition.current = el.value;
    };
    const onEnd = () => {
      const prev = beforeComposition.current;
      beforeComposition.current = null;
      if (prev !== null) flow(prev, el.value, "insertText");
    };
    el.addEventListener("beforeinput", onBefore);
    el.addEventListener("compositionstart", onStart);
    el.addEventListener("compositionend", onEnd);
    return () => {
      el.removeEventListener("beforeinput", onBefore);
      el.removeEventListener("compositionstart", onStart);
      el.removeEventListener("compositionend", onEnd);
    };
  }, [flow, textareaRef]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      const prev = valueRef.current;
      onChange(next);
      onTypingChange?.(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => onTypingChange?.(false), 2500);
      // While a word is still being formed, wait for it to be finished (compositionend).
      if (!(e.nativeEvent as InputEvent).isComposing && beforeComposition.current === null) flow(prev, next, lastInputType.current);
    },
    [onChange, onTypingChange, flow],
  );

  return (
    <main
      className={`sheet${prefs.ruled ? " ruled" : ""}`}
      onPointerDown={(e) => {
        // Tapping anywhere on the sheet puts the cursor in the page, like touching the paper.
        if (e.target === e.currentTarget && e.pointerType !== "pen") setTimeout(() => textareaRef.current?.focus(), 0);
        if (e.pointerType !== "pen") onTypingChange?.(false);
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
