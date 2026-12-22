"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Shows exactly how the phone delivers pen writing to a web page, so the "flows on one line" rules
 * can be matched to it. Letters become "a" and digits "0", so a screenshot doesn't show what you wrote.
 * Nothing here is saved or sent anywhere.
 */
const mask = (s: string | null | undefined) =>
  s == null ? "–" : `"${s.replace(/\p{L}/gu, "a").replace(/\p{N}/gu, "0").replace(/\n/g, "⏎").replace(/ /g, "·")}"`;

export function PenCheck() {
  const box = useRef<HTMLTextAreaElement>(null);
  const [log, setLog] = useState<string[]>([]);
  const start = useRef(0);
  const lastPen = useRef(0);
  const penSeen = useRef({ touch: 0, hover: 0 });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    start.current = performance.now();
    const t = () => ((performance.now() - start.current) / 1000).toFixed(2).padStart(6);
    const add = (line: string) => setLog((l) => [`${t()}  ${line}`, ...l].slice(0, 80));
    const sincePen = () => (lastPen.current ? `pen ${Math.round(performance.now() - lastPen.current)} ms ago` : "no pen seen");

    const onPointer = (e: PointerEvent) => {
      if (e.pointerType !== "pen") return;
      const gap = performance.now() - lastPen.current;
      lastPen.current = performance.now();
      const touching = e.buttons !== 0 || e.type === "pointerdown";
      if (touching) penSeen.current.touch++;
      else penSeen.current.hover++;
      // One line per burst of pen movement, plus every press and lift.
      if (e.type !== "pointermove" || gap > 400) add(`pen ${e.type.replace("pointer", "")} ${touching ? "touching" : "hovering"} buttons=${e.buttons} button=${e.button}${e.target === el ? " (on the box)" : ""}`);
    };
    const onBefore = (e: InputEvent) => add(`beforeinput ${e.inputType} ${mask(e.data)}${e.isComposing ? " composing" : ""}${e.cancelable ? "" : " (can't cancel)"} · ${sincePen()}`);
    const onInput = (e: Event) => {
      const ie = e as InputEvent;
      add(`input ${ie.inputType} · box has ${el.value.split("\n").length} line(s)`);
    };
    const onComp = (e: CompositionEvent) => add(`${e.type.replace("composition", "composition ")} ${mask(e.data)}`);
    const onKey = (e: KeyboardEvent) => add(`key ${["Enter", "Backspace", "Unidentified", "Process"].includes(e.key) ? e.key : "(a key)"} code=${e.keyCode}`);

    const pointerTypes = ["pointerdown", "pointerup", "pointermove", "pointerover", "pointercancel"] as const;
    pointerTypes.forEach((p) => document.addEventListener(p, onPointer, { capture: true, passive: true }));
    el.addEventListener("beforeinput", onBefore);
    el.addEventListener("input", onInput);
    (["compositionstart", "compositionupdate", "compositionend"] as const).forEach((c) => el.addEventListener(c, onComp));
    el.addEventListener("keydown", onKey);
    const chrome = /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? "?";
    const android = /Android (\d+)/.exec(navigator.userAgent)?.[1] ?? "?";
    add(`Chrome ${chrome}, Android ${android}, hover ${matchMedia("(any-hover: hover)").matches ? "yes" : "no"}, handwriting API ${"createHandwritingRecognizer" in navigator ? "yes" : "no"}`);
    return () => {
      pointerTypes.forEach((p) => document.removeEventListener(p, onPointer, { capture: true }));
      el.removeEventListener("beforeinput", onBefore);
      el.removeEventListener("input", onInput);
      (["compositionstart", "compositionupdate", "compositionend"] as const).forEach((c) => el.removeEventListener(c, onComp));
      el.removeEventListener("keydown", onKey);
    };
  }, []);

  const text = () => [`Natter pen check · pen touches ${penSeen.current.touch}, hovers ${penSeen.current.hover}`, ...[...log].reverse()].join("\n");

  return (
    <div className="stack">
      <p>
        Write a long sentence in the box with the S-Pen, carrying on onto the next row when you reach the edge. Then tap Enter once on Samsung&apos;s handwriting toolbar. Letters show as <code>a</code>, so a screenshot or a copy doesn&apos;t reveal your words. Nothing is saved or sent.
      </p>
      <textarea ref={box} className="input pen-box" rows={5} aria-label="Pen practice box" spellCheck={false} autoComplete="off" />
      <div className="row">
        <button type="button" className="btn small" onClick={() => void navigator.clipboard.writeText(text()).catch(() => undefined)}>
          Copy the log
        </button>
        <button
          type="button"
          className="btn small quiet"
          onClick={() => {
            setLog([]);
            if (box.current) box.current.value = "";
          }}
        >
          Clear
        </button>
      </div>
      <pre className="pen-log" aria-label="What the phone sent" aria-live="off">
        {log.join("\n") || "Nothing yet."}
      </pre>
    </div>
  );
}
