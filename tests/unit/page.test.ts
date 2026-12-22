import { describe, expect, it } from "vitest";
import { assistTyping, countBoxes, drawingIds, fromMarkdown, insertDrawing, joinPage, locate, removeDrawing, splitPage, styleLine, tickLine, toggleBoxes, toMarkdown, wordsOnly, type Segment } from "@/lib/page";

const yes = () => true;

/** Types `what` at the caret, the way a keyboard does, and returns the page with the caret shown as "|". */
function type(before: string, what: string): string {
  const at = before.indexOf("|");
  const prev = before.replace("|", "");
  const next = prev.slice(0, at) + what + prev.slice(at);
  const r = assistTyping(prev, next, at + what.length) ?? { text: next, caret: at + what.length };
  return `${r.text.slice(0, r.caret)}|${r.text.slice(r.caret)}`;
}
function backspace(before: string): string {
  const at = before.indexOf("|");
  const prev = before.replace("|", "");
  const next = prev.slice(0, at - 1) + prev.slice(at);
  const r = assistTyping(prev, next, at - 1) ?? { text: next, caret: at - 1 };
  return `${r.text.slice(0, r.caret)}|${r.text.slice(r.caret)}`;
}

describe("drawings between the words", () => {
  it("splits and joins without changing anything", () => {
    for (const body of ["", "just words\n\nmore", "a\n![drawing](d1)\nb", "![drawing](d1)", "![drawing](d1)\n![drawing](d2)\nend", "\n\n![drawing](d1)\n\n\nafter", "a\n\n![drawing](d1)"]) {
      expect(joinPage(splitPage(body, yes)), JSON.stringify(body)).toBe(body);
    }
  });

  it("always leaves somewhere to write before and after every drawing", () => {
    const parts = splitPage("![drawing](d1)\n![drawing](d2)", yes);
    expect(parts.map((p) => p.type)).toEqual(["text", "drawing", "text", "drawing", "text"]);
  });

  it("text that only looks like a drawing stays text", () => {
    expect(splitPage("see ![drawing](d1) here\n![drawing](unknown)", (id) => id === "d1")).toEqual([{ type: "text", text: "see ![drawing](d1) here\n![drawing](unknown)" }]);
    expect(drawingIds("x\n![drawing](d1)\n ![drawing](no)\n![drawing](d2)")).toEqual(["d1", "d2"]);
    expect(wordsOnly("a\n![drawing](d1)\nb")).toBe("a\nb");
  });

  it("puts a drawing after the line the cursor is on, never through the middle of a word", () => {
    const one = splitPage("first line\nsecond line", yes);
    expect(joinPage(insertDrawing(one, 0, 3, "d1"))).toBe("first line\n![drawing](d1)\nsecond line");
    expect(joinPage(insertDrawing(one, 0, 22, "d1"))).toBe("first line\nsecond line\n![drawing](d1)");
    expect(joinPage(insertDrawing(one, 0, 0, "d1"))).toBe("![drawing](d1)\nfirst line\nsecond line");
    expect(joinPage(insertDrawing(splitPage("", yes), 0, 0, "d1"))).toBe("![drawing](d1)");
    expect(joinPage(insertDrawing(splitPage("title\n", yes), 0, 6, "d1"))).toBe("title\n![drawing](d1)");
  });

  it("finds the right spot for the cursor in any part of the page", () => {
    for (const body of ["abc\ndef", "ab\n![drawing](d1)\ncd\nef", "![drawing](d1)\nxy", "a\n![drawing](d1)\n![drawing](d2)\nb", "\n\n![drawing](d1)\n\nq"]) {
      expect(joinPage(splitPage(body, yes))).toBe(body);
      const parts = splitPage(body, yes);
      for (let i = 0; i < body.length; i++) {
        if (body[i] === "\n") continue;
        const { index, caret } = locate(parts, i);
        const part = parts[index]!;
        expect(part.type).toBe("text");
        const line = body.slice(body.lastIndexOf("\n", i) + 1).split("\n")[0]!;
        if (!line.startsWith("![")) expect((part as { text: string }).text[caret], `${JSON.stringify(body)} at ${i}`).toBe(body[i]);
      }
      const end = locate(parts, body.length);
      expect(end.index).toBe(parts.length - 1);
      expect(end.caret).toBe((parts[end.index] as { text: string }).text.length);
    }
  });

  it("removing a drawing puts the words back together", () => {
    const parts: Segment[] = splitPage("a\n![drawing](d1)\nb\n![drawing](d2)", yes);
    expect(joinPage(removeDrawing(parts, "d1"))).toBe("a\nb\n![drawing](d2)");
    expect(joinPage(removeDrawing(parts, "d2"))).toBe("a\n![drawing](d1)\nb");
    expect(removeDrawing(parts, "zzz")).toBe(parts);
  });
});

describe("lists that write themselves", () => {
  it("Enter starts the next item, with a fresh box or the next number", () => {
    expect(type("Groceries\n☐ milk|", "\n")).toBe("Groceries\n☐ milk\n☐ |");
    expect(type("☑ milk|", "\n")).toBe("☑ milk\n☐ |");
    expect(type("- one|\nafter", "\n")).toBe("- one\n- |\nafter");
    expect(type("9. nine|", "\n")).toBe("9. nine\n10. |");
    expect(type("  - nested|", "\n")).toBe("  - nested\n  - |");
    expect(type("> quoted|", "\n")).toBe("> quoted\n> |");
  });

  it("splitting an item in the middle keeps both halves as items", () => {
    expect(type("☐ milk| and eggs", "\n")).toBe("☐ milk\n☐ | and eggs");
  });

  it("Enter on an empty item ends the list", () => {
    expect(type("☐ milk\n☐ |", "\n")).toBe("☐ milk\n|");
    expect(type("- |\nafter", "\n")).toBe("|\nafter");
  });

  it("works when the keyboard corrects the last word in the same step as Enter", () => {
    const prev = "☐ mlik";
    const next = "☐ milk\n";
    expect(assistTyping(prev, next, next.length)).toEqual({ text: "☐ milk\n☐ ", caret: 9 });
  });

  it("leaves ordinary writing alone", () => {
    expect(type("Dear diary,|", "\n")).toBe("Dear diary,\n|");
    expect(type("5 - 3|", "\n")).toBe("5 - 3\n|");
    expect(type("|", "\n")).toBe("\n|");
    expect(type("a|", " ")).toBe("a |");
    expect(type("an array [0]|", " ")).toBe("an array [0] |");
  });

  it("typing [] makes a tick box", () => {
    expect(type("[]|", " ")).toBe("☐ |");
    expect(type("- [ ]|", " ")).toBe("☐ |");
    expect(type("todo\n[x]|done", " ")).toBe("todo\n☑ |done");
  });

  it("deleting back into a tick box removes the whole box", () => {
    expect(backspace("☐ |milk")).toBe("|milk");
    expect(backspace("a\n☑ |")).toBe("a\n|");
    expect(backspace("milk |")).toBe("milk|");
  });

  it("the List button adds boxes to the chosen lines and takes them away again", () => {
    expect(toggleBoxes("", 0, 0)).toEqual({ text: "☐ ", start: 2, end: 2 });
    const on = toggleBoxes("milk\n\neggs\nbread", 2, 12);
    expect(on.text).toBe("☐ milk\n\n☐ eggs\n☐ bread");
    expect(on.start).toBe(4);
    expect(toggleBoxes(on.text, on.start, on.end).text).toBe("milk\n\neggs\nbread");
    expect(toggleBoxes("- milk", 6, 6)).toEqual({ text: "☐ milk", start: 6, end: 6 });
    expect(toggleBoxes("a\nb\nc", 2, 2).text).toBe("a\n☐ b\nc"); // only the line the cursor is on
    expect(toggleBoxes("a\nb", 1, 1).text).toBe("☐ a\nb");
  });

  it("ticks one line only", () => {
    expect(tickLine("☐ a\n☐ b", 1)).toBe("☐ a\n☑ b");
    expect(tickLine("☐ a\n☑ b", 1)).toBe("☐ a\n☐ b");
    expect(tickLine("no box", 0)).toBe("no box");
    expect(tickLine("a", 9)).toBe("a");
    expect(countBoxes("☐ a\n  ☑ b\n☐ c\nnot ☐ this")).toEqual({ open: 2, done: 1 });
  });
});

describe("the styled copy matches the typed text letter for letter", () => {
  const lines = ["", "plain", "☐ buy milk #home", "☑ done", "☐", "- a bullet", "> a quote", ">", "## Heading", "#tag at the start", "see https://example.com/a?b=1, and (https://x.org/y).", "#one#two", "   ☐ nested #x", "https://example.com", "*", "ሰላም #አማርኛ 👍🏽 ok", "a  b   c ", "http://"];
  it.each(lines)("%j", (line) => {
    expect(styleLine(line).tokens.map((t) => t.text).join("")).toBe(line);
  });

  it("knows what it is looking at", () => {
    expect(styleLine("☐ x").kind).toBe("open");
    expect(styleLine("☑ x").kind).toBe("done");
    expect(styleLine("- x").kind).toBe("bullet");
    expect(styleLine("> x").kind).toBe("quote");
    expect(styleLine("# x").kind).toBe("heading");
    expect(styleLine("#x").kind).toBe("text");
    const links = styleLine("see https://example.com/a?b=1, and (https://x.org/y).").tokens.filter((t) => t.type === "link");
    expect(links.map((l) => l.text)).toEqual(["https://example.com/a?b=1", "https://x.org/y"]);
    expect(styleLine("javascript:alert(1)").tokens.some((t) => t.type === "link")).toBe(false);
  });
});

describe("to and from other apps", () => {
  it("tick boxes survive a round trip through Markdown", () => {
    const body = "Groceries\n☐ milk\n  ☑ eggs\nplain";
    expect(toMarkdown(body)).toBe("Groceries\n- [ ] milk\n  - [x] eggs\nplain");
    expect(fromMarkdown(toMarkdown(body))).toBe(body);
  });
});
