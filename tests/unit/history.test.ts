import { beforeEach, describe, expect, it } from "vitest";
import { History, changedRange } from "@/lib/history";

let h: History<{ body: string }>;
let body: string;
let t: number;
const to = (next: string, kind: "typing" | "step" | "same" = "typing", wait = 100) => {
  t += wait;
  h.record({ body }, { body: next }, kind, t);
  body = next;
};
const type = (text: string, wait = 100) => {
  for (const ch of text) to(body + ch, "typing", wait);
};
const undo = () => {
  const back = h.undo({ body });
  if (back) body = back.body;
  return body;
};
const redo = () => {
  const f = h.redo({ body });
  if (f) body = f.body;
  return body;
};

beforeEach(() => {
  h = new History();
  body = "";
  t = 1000;
});

describe("undo", () => {
  it("takes back a burst of typing in one go, and a pause starts a new step", () => {
    type("Hello there");
    type(" again", 100);
    t += 2000;
    type("!!");
    expect(undo()).toBe("Hello there again");
    expect(undo()).toBe("");
    expect(h.canUndo).toBe(false);
    expect(redo()).toBe("Hello there again");
    expect(redo()).toBe("Hello there again!!");
    expect(h.canRedo).toBe(false);
  });

  it("rescues a page that was selected and replaced by one letter", () => {
    type("A whole page of thoughts");
    to("x"); // straight after typing, no pause
    expect(undo()).toBe("A whole page of thoughts");
  });

  it("typing on after a slip doesn't join the slip", () => {
    type("A whole page of thoughts about the day");
    to("x");
    type("yz");
    expect(undo()).toBe("x");
    expect(undo()).toBe("A whole page of thoughts about the day");
  });

  it("deleting is separate from typing", () => {
    type("cats");
    to("cat");
    to("ca");
    expect(undo()).toBe("cats");
    expect(undo()).toBe("");
  });

  it("a long run without a pause still breaks between words", () => {
    type("one two three four five six seven eight nine ten eleven twelve");
    const back = undo();
    expect(back.length).toBeGreaterThan(20);
    expect(back.endsWith(" ")).toBe(false); // the break is before a space
    expect("one two three four five six seven eight nine ten eleven twelve".startsWith(back)).toBe(true);
  });

  it("ticking a box is always its own step, however quickly it follows", () => {
    type("☐ milk");
    to("☑ milk", "step");
    type(" done");
    expect(undo()).toBe("☑ milk");
    expect(undo()).toBe("☐ milk");
  });

  it("a whole drawing session is one step", () => {
    type("plan");
    to("plan\n[d]", "step", 2000);
    to("plan\n[d]", "same", 5000);
    to("plan\n[d]", "same", 5000);
    expect(undo()).toBe("plan");
  });

  it("new typing after an undo drops the redo, like everywhere else", () => {
    type("abc");
    undo();
    type("z");
    expect(h.canRedo).toBe(false);
  });

  it("doesn't grow without limit", () => {
    for (let i = 0; i < 500; i++) to(`${i}`, "step");
    let n = 0;
    while (h.canUndo) {
      undo();
      n++;
    }
    expect(n).toBe(200);
  });
});

describe("where the cursor goes after an undo", () => {
  it("finds the changed stretch", () => {
    expect(changedRange("hello world", "hello big world")).toEqual({ from: 6, to: 10 });
    expect(changedRange("hello big world", "hello world")).toEqual({ from: 6, to: 6 });
    expect(changedRange("", "abc")).toEqual({ from: 0, to: 3 });
    expect(changedRange("aaa", "aaaa")).toEqual({ from: 3, to: 4 });
    expect(changedRange("same", "same")).toEqual({ from: 4, to: 4 });
  });
});
