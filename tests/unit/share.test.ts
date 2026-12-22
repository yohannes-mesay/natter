import { describe, expect, it } from "vitest";
import { buildPayload } from "@/lib/note";
import { composeShare } from "@/lib/share";

describe("composeShare", () => {
  it("makes a quote with a title and a source from the three shared fields", () => {
    const r = composeShare({ title: "An essay on habits", text: "Small habits compound.", url: "https://example.com/essay" })!;
    expect(r.body).toBe("An essay on habits\n\n> Small habits compound.\n\nhttps://example.com/essay\n\n");
    expect(r.source).toEqual({ url: "https://example.com/essay" });
  });

  it("finds the link when Chrome appends it to the selected text", () => {
    const r = composeShare({ text: "Small habits compound.\nhttps://example.com/essay" })!;
    expect(r.body).toBe("> Small habits compound.\n\nhttps://example.com/essay\n\n");
    expect(r.source?.url).toBe("https://example.com/essay");
  });

  it("treats text that is only a link as the source, not a quote", () => {
    const r = composeShare({ title: "Interesting read", text: "https://example.com/read" })!;
    expect(r.body).toBe("Interesting read\n\nhttps://example.com/read\n\n");
  });

  it("leaves a link in the middle of a sentence alone", () => {
    const r = composeShare({ text: "See https://example.com/a for more, then think." })!;
    expect(r.source).toBeUndefined();
    expect(r.body).toBe("> See https://example.com/a for more, then think.\n\n");
  });

  it("quotes every line of a multi-line selection, keeping blank lines inside the quote", () => {
    expect(composeShare({ text: "one\n\ntwo" })!.body).toBe("> one\n>\n> two\n\n");
  });

  it("never turns a non-web address into a source", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "not a url"]) {
      const r = composeShare({ text: "words", url })!;
      expect(r.source).toBeUndefined();
      expect(r.body).not.toContain(url);
    }
  });

  it("does not repeat a title that equals the text", () => {
    expect(composeShare({ title: "Same", text: "Same" })!.body).toBe("> Same\n\n");
  });

  it("returns nothing when there is nothing to keep", () => {
    expect(composeShare({})).toBeNull();
    expect(composeShare({ title: " ", text: "  ", url: "" })).toBeNull();
  });

  it("produces a page the app recognises as a reading note with a source and a sensible title", () => {
    const r = composeShare({ title: "An essay on habits", text: "Small habits compound.", url: "https://example.com/essay" })!;
    const p = buildPayload(r.body, r.source ? { source: r.source } : undefined);
    expect(p.kind).toBe("reading");
    expect(p.source).toEqual({ url: "https://example.com/essay" });
    expect(p.title).toBe("An essay on habits");
  });

  it("caps a huge selection", () => {
    const r = composeShare({ text: "x".repeat(100_000) })!;
    expect(r.body.length).toBeLessThan(21_000);
  });
});
