import { describe, expect, it } from "vitest";
import { flowPenWriting, type PenContext } from "@/lib/pen";

const pen: PenContext = { pen: true, enter: false, inputType: "insertText" };

/** Applies one change the way the page does: the fix, if any, replaces what was written. */
function write(before: string, at: number, written: string, ctx: PenContext = pen): string {
  const next = before.slice(0, at) + written + before.slice(at);
  const fix = flowPenWriting(before, next, ctx);
  return fix ? next.slice(0, fix.from) + fix.text + next.slice(fix.to) : next;
}

describe("pen writing flows on", () => {
  it("a sentence written across two rows stays one line", () => {
    expect(write("", 0, "The quick brown\nfox jumps")).toBe("The quick brown fox jumps");
    expect(write("", 0, "one\ntwo\nthree")).toBe("one two three");
    expect(write("", 0, "spaces at the end   \n  and start")).toBe("spaces at the end and start");
  });

  it("carrying on after what's already on the line", () => {
    expect(write("Today I", 7, "\nwent for a walk")).toBe("Today I went for a walk");
    expect(write("Today I ", 8, "\nwent")).toBe("Today I went");
    expect(write("Ends with a dot.", 16, "\nNext sentence")).toBe("Ends with a dot. Next sentence");
  });

  it("joins a word broken at the edge with a hyphen", () => {
    expect(write("", 0, "an exam-\nple of it")).toBe("an example of it");
    expect(write("an exam-", 8, "\nple")).toBe("an example");
    expect(write("", 0, "well-\nKnown")).toBe("well- Known"); // a capital after: not a broken word
  });

  it("writing into the middle of a line doesn't break it", () => {
    expect(write("first second", 6, "and a half\n")).toBe("first and a half second");
  });

  it("leaves deliberate new lines alone", () => {
    expect(write("milk", 4, "\n")).toBe("milk\n"); // Enter, Samsung's toolbar Enter, the ↵ button
    expect(write("milk", 4, "\n\n")).toBe("milk\n\n");
    expect(write("a", 1, "\nb", { ...pen, enter: true })).toBe("a\nb");
    expect(write("", 0, "a\nb", { ...pen, inputType: "insertLineBreak" })).toBe("a\nb");
  });

  it("leaves pasted text, keyboards and voice typing alone", () => {
    expect(write("", 0, "line one\nline two", { ...pen, inputType: "insertFromPaste" })).toBe("line one\nline two");
    expect(write("", 0, "line one\nline two", { ...pen, pen: false })).toBe("line one\nline two");
    expect(write("ab", 2, "c")).toBe("abc");
    expect(write("", 0, "plain words")).toBe("plain words");
  });

  it("deleting with a scratch-out gesture is untouched", () => {
    const before = "keep this\nremove me";
    expect(flowPenWriting(before, "keep this\n", pen)).toBeNull();
  });

  it("an empty line before the writing means a new paragraph was already started", () => {
    expect(write("Para one\n", 9, "\nmore")).toBe("Para one\n\nmore");
    expect(write("Para one\n\n", 10, "new para\nflows")).toBe("Para one\n\nnew para flows");
  });

  it("other scripts and numbers flow on too", () => {
    expect(write("", 0, "ሰላም እንዴት\nነህ")).toBe("ሰላም እንዴት ነህ");
    expect(write("", 0, "call at 5\n30 pm")).toBe("call at 5 30 pm");
  });
});
