import { describe, expect, it } from "vitest";
import { buildPayload, deriveTitle, drawingsKey, excerpt, extractSource, extractTags, highlight, snippet, type DrawingBlock } from "@/lib/note";

describe("page helpers", () => {
  it("uses the first real line as the title, without markdown markers", () => {
    expect(deriveTitle("\n\n# A good day\nmore")).toBe("A good day");
    expect(deriveTitle("> a quote I liked\nmy thoughts")).toBe("a quote I liked");
    expect(deriveTitle("   ")).toBe("");
    expect(deriveTitle("3 things I learned")).toBe("3 things I learned"); // a number that belongs to the sentence stays
    expect(deriveTitle("1. first\n2. second")).toBe("first");
    expect(deriveTitle("☐ call the bank")).toBe("call the bank");
    expect(deriveTitle("#reading #habits\nAtomic Habits, chapter 2")).toBe("Atomic Habits, chapter 2");
    expect(deriveTitle("#reading")).toBe("#reading");
    expect(deriveTitle("![drawing](k3x9)\nunder the sketch")).toBe("under the sketch");
    expect(deriveTitle("x".repeat(200)).length).toBeLessThanOrEqual(80);
  });

  it("finds #tags but not headings, URL fragments or mid-word hashes", () => {
    expect(extractTags("thinking about #stoicism and #Habits\n# Not a tag\nsee https://x.com/#section a#b")).toEqual(["stoicism", "habits"]);
    expect(extractTags("#one #one #ONE")).toEqual(["one"]);
    expect(extractTags("#café #привет")).toEqual(["café", "привет"]);
  });

  it("treats a link on its own line as the source of a reading note", () => {
    expect(extractSource("a thought\nhttps://example.com/article?id=1\nmore")).toEqual({ url: "https://example.com/article?id=1" });
    expect(extractSource("see https://example.com inline")).toBeUndefined();
    const reading = buildPayload("> quote\nhttps://example.com/a\nmy take");
    expect(reading.kind).toBe("reading");
    expect(reading.source?.url).toBe("https://example.com/a");
    expect(buildPayload("just a thought").kind).toBe("note");
  });

  it("makes a short preview that skips the title line", () => {
    expect(snippet({ title: "T", body: "T\nsecond line\nthird" })).toBe("second line third");
    expect(snippet({ title: "Only", body: "Only" })).toBe(""); // the title already says it; don't repeat it
    expect(snippet({ title: "Groceries", body: "Groceries\n☐ milk\n☑ eggs\n- bread" })).toBe("milk · eggs · bread");
    const long = `${"word ".repeat(30)}end`;
    const s = snippet({ title: deriveTitle(long), body: long });
    expect(s.startsWith("…")).toBe(true); // one long paragraph: carries on where the title stopped
    expect(s).toContain("end");
  });

  it("a page that is only a drawing is named after the words on it", () => {
    const d = (text: string): DrawingBlock => ({ type: "drawing", id: "k3x9", rev: "r1", box: { x: 0, y: 0, w: 10, h: 10 }, text, thumb: "" });
    expect(buildPayload("![drawing](k3x9)", { blocks: [d("How money moves · bank · me")] }).title).toBe("How money moves");
    expect(buildPayload("![drawing](k3x9)", { blocks: [d("")] }).title).toBe("Drawing");
    expect(buildPayload("My plan\n![drawing](k3x9)", { blocks: [d("x")] }).title).toBe("My plan");
    expect(buildPayload("hello").blocks).toBeUndefined();
    expect(drawingsKey([d("a")])).toBe("k3x9:r1");
  });

  it("shows the part of the page that matched a search, with the words marked", () => {
    const body = `Morning walk\n${"The air was cold and the street was empty. ".repeat(6)}I finally understood what the book meant by compounding.`;
    const pieces = excerpt({ title: "Morning walk", body }, ["compounding"]);
    expect(pieces.find((p) => p.hit)?.text).toBe("compounding");
    expect(pieces.map((p) => p.text).join("").length).toBeLessThanOrEqual(142);
    expect(pieces[0]!.text.startsWith("…")).toBe(true);
    // Words inside a drawing count too.
    const drawn = excerpt({ title: "Plan", body: "Plan", blocks: [{ type: "drawing", id: "a", rev: "r", box: { x: 0, y: 0, w: 1, h: 1 }, text: "savings · rent", thumb: "" }] }, ["rent"]);
    expect(drawn.find((p) => p.hit)?.text).toBe("rent");
  });

  it("highlights safely whatever characters were searched for", () => {
    expect(highlight("a+b (c) [d]", ["a+b", "(c)", "[d]"]).filter((p) => p.hit).map((p) => p.text)).toEqual(["a+b", "(c)", "[d]"]);
    expect(highlight("Nothing here", ["zzz"])).toEqual([{ text: "Nothing here", hit: false }]);
    expect(highlight("", ["a"])).toEqual([]);
    expect(highlight("Habit habits HABIT", ["habit"]).filter((p) => p.hit)).toHaveLength(3);
  });
});
