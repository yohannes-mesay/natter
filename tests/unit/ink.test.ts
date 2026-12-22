import { describe, expect, it } from "vitest";
import { addNext, itemBox, attachLine, contentsOf, duplicateItems, erasedBy, growToFit, headForLine, type InkItem, itemAt, itemsBox, type LineItem, linePath, makeStroke, makeThumb, moveItems, newInkId, onGrid, outlinePoints, packPoints, type Point, readItems, recognize, reconnect, scaleItems, shapeAt, type ShapeItem, type ShapeKind, type StrokeItem, strokePath, textWidth, thinPoints, toSvg, unpackPoints, wordsIn, wrapText } from "@/lib/ink";

/** A repeatable random source, so a failure is always the same failure. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An unsteady hand: slow wobble, small tremor, a tilt, a random starting place, and a missed or overshot ending. */
function handDrawn(k: ShapeKind, seed: number): Point[] {
  const r = rng(seed);
  const w = 70 + r() * 180;
  const h = k === "oval" || k === "rect" ? 50 + r() * 150 : w * (0.7 + r() * 0.5);
  const outline = outlinePoints({ k, x: 100, y: 100, w, h }, 120);
  const start = Math.floor(r() * outline.length);
  const dir = r() < 0.5 ? 1 : -1;
  const tilt = (r() - 0.5) * 0.2; // up to ±6 degrees
  const wobble = Math.min(w, h) * (0.015 + r() * 0.03);
  const phase = r() * 6;
  const extra = Math.round((r() - 0.45) * 10); // stops a little short, or goes a little past
  const pts: Point[] = [];
  const n = outline.length + extra;
  for (let i = 0; i < n; i++) {
    const [x, y] = outline[(((start + dir * i) % outline.length) + outline.length) % outline.length]!;
    const dx = x - 100 - w / 2;
    const dy = y - 100 - h / 2;
    const bump = wobble * Math.sin(i / 9 + phase);
    pts.push([
      100 + w / 2 + dx * Math.cos(tilt) - dy * Math.sin(tilt) + bump + (r() - 0.5) * 1.6,
      100 + h / 2 + dx * Math.sin(tilt) + dy * Math.cos(tilt) - bump * 0.7 + (r() - 0.5) * 1.6,
      0.5,
    ]);
  }
  return pts;
}

const path = (...corners: [number, number][]): Point[] =>
  corners.flatMap(([x, y], i) => {
    if (i === 0) return [[x, y, 0.5] as Point];
    const [ax, ay] = corners[i - 1]!;
    return Array.from({ length: 14 }, (_, j) => [ax + ((x - ax) * (j + 1)) / 14, ay + ((y - ay) * (j + 1)) / 14, 0.5] as Point);
  });

const box = (id: string, x: number, y: number, w = 100, h = 60, k: ShapeKind = "rect"): ShapeItem => ({ t: "b", id, k, x, y, w, h, c: 0, s: 2 });
const line = (id: string, x1: number, y1: number, x2: number, y2: number, more: Partial<LineItem> = {}): LineItem => ({ t: "l", id, x1, y1, x2, y2, c: 0, s: 2, ...more });

describe("packing strokes", () => {
  it("keeps every point within an eighth of a pixel, and pressure within a step", () => {
    const r = rng(7);
    const pts: Point[] = Array.from({ length: 400 }, (_, i) => [i * 1.7 + r() * 30 - 500, Math.sin(i / 8) * 300 + r(), r()]);
    const { x, y, p } = packPoints(pts, true);
    const back = unpackPoints({ p, pen: 1 });
    expect(back).toHaveLength(pts.length);
    back.forEach(([bx, by, bp], i) => {
      expect(Math.abs(bx + x - pts[i]![0])).toBeLessThanOrEqual(0.14);
      expect(Math.abs(by + y - pts[i]![1])).toBeLessThanOrEqual(0.14);
      expect(Math.abs(bp - pts[i]![2])).toBeLessThanOrEqual(0.04);
    });
  });

  it("is small: a page of handwriting stays far below the upload limit", () => {
    const r = rng(3);
    let chars = 0;
    for (let s = 0; s < 400; s++) {
      const pts: Point[] = Array.from({ length: 90 }, (_, i) => [i * 0.9 + r(), Math.sin(i / 5 + s) * 12 + r(), 0.3 + r() * 0.3]);
      chars += JSON.stringify(makeStroke(pts, { c: 0, w: 4, pen: true })).length;
    }
    expect(chars).toBeLessThan(120_000);
  });

  it("survives damaged data instead of throwing", () => {
    expect(unpackPoints({ p: "!!!" })).toEqual([]);
    expect(unpackPoints({ p: "AAgg" }).length).toBeLessThanOrEqual(1);
    expect(() => unpackPoints({ p: "////////////////////////" })).not.toThrow();
  });

  it("thins dense points but never loses the ends", () => {
    const pts: Point[] = Array.from({ length: 100 }, (_, i) => [i * 0.3, 0, 0.5]);
    const thin = thinPoints(pts, 2);
    expect(thin.length).toBeLessThan(20);
    expect(thin[0]).toEqual(pts[0]);
    expect(thin[thin.length - 1]).toEqual(pts[99]);
  });

  it("a single tap still makes a visible dot", () => {
    const dot = makeStroke([[10, 10, 0.5]], { c: 0, w: 4, pen: false });
    expect(unpackPoints(dot)).toHaveLength(1);
    expect(strokePath(unpackPoints(dot), dot.w, false)).toMatch(/^M.*Z$/);
  });

  it("ids are valid and different", () => {
    const ids = new Set(Array.from({ length: 500 }, newInkId));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{10}$/);
  });
});

describe("make it neat", () => {
  it("recognises at least 95% of unsteady shapes, whatever corner they start from", () => {
    const score: Record<string, number> = {};
    const N = 150;
    for (const k of ["rect", "oval", "diamond", "triangle"] as const) {
      let right = 0;
      for (let i = 0; i < N; i++) {
        const got = recognize(handDrawn(k, i * 31 + k.length * 1009), true);
        if (got?.kind === "shape" && got.k === k) right++;
      }
      score[k] = right / N;
    }
    for (const [k, s] of Object.entries(score)) expect(s, `${k}: ${JSON.stringify(score)}`).toBeGreaterThanOrEqual(0.95);
  });

  it("puts the neat shape where the rough one was", () => {
    const got = recognize(handDrawn("rect", 5), true);
    if (got?.kind !== "shape") throw new Error("not a shape");
    const rough = itemsBox([makeStroke(handDrawn("rect", 5), { c: 0, w: 1, pen: false })], 0);
    expect(Math.abs(got.x - rough.x)).toBeLessThan(16);
    expect(Math.abs(got.y - rough.y)).toBeLessThan(16);
    expect(Math.abs(got.w - rough.w)).toBeLessThan(24);
  });

  it("a nearly square box becomes square, a nearly level line becomes level", () => {
    const sq = recognize(path([0, 0], [100, 2], [101, 95], [1, 93], [0, 1]), true);
    expect(sq).toMatchObject({ kind: "shape", k: "rect" });
    if (sq?.kind === "shape") expect(sq.w).toBe(sq.h);
    const l = recognize(path([10, 50], [200, 58]));
    expect(l).toMatchObject({ kind: "line", head: false, y1: 50, y2: 50 });
  });

  it("recognises a line in any direction and leaves a clearly bent one alone", () => {
    for (const to of [[120, 80], [-90, 140], [0, -160], [150, 0]] as [number, number][]) {
      expect(recognize(path([0, 0], to))).toMatchObject({ kind: "line", head: false });
    }
    expect(recognize(path([0, 0], [80, 60], [160, 0]))).toBeNull();
  });

  it("recognises an arrow drawn in one go, pointing the right way", () => {
    const zigzag = recognize(path([0, 0], [160, 0], [140, -16], [160, 0], [140, 16]));
    expect(zigzag).toMatchObject({ kind: "line", head: true, x1: 0, x2: 160 });
    const hook = recognize(path([200, 100], [40, 100], [62, 84], [60, 118]));
    expect(hook).toMatchObject({ kind: "line", head: true, x1: 200, x2: 40 });
  });

  it("never mistakes ordinary handwriting for a shape while you are just writing", () => {
    const letters: Record<string, Point[]> = {
      L: path([0, 0], [0, 60], [34, 60]),
      V: path([0, 0], [20, 60], [42, 0]),
      U: Array.from({ length: 40 }, (_, i) => [20 - 20 * Math.cos((i / 39) * Math.PI), 40 + 24 * Math.sin((i / 39) * Math.PI) - (i < 5 ? 30 - i * 6 : i > 34 ? (i - 34) * 6 : 0), 0.5]),
      S: Array.from({ length: 50 }, (_, i) => [20 + 18 * Math.sin((i / 49) * 2 * Math.PI), i * 1.4, 0.5]),
      six: Array.from({ length: 60 }, (_, i) => {
        const a = (i / 59) * 3.2 * Math.PI;
        const r = 34 - (i / 59) * 18;
        return [40 + r * Math.cos(a - 1.2), 40 + r * Math.sin(a - 1.2), 0.5];
      }),
      z: path([0, 0], [50, 0], [0, 50], [50, 50]),
      wave: Array.from({ length: 80 }, (_, i) => [i * 2, 10 * Math.sin(i / 4), 0.5]),
      scribble: Array.from({ length: 200 }, (_, i) => [60 + (20 + i / 8) * Math.cos(i / 6), 60 + (20 + i / 8) * Math.sin(i / 6), 0.5]),
    };
    for (const [name, pts] of Object.entries(letters)) expect(recognize(pts), name).toBeNull();
  });

  it("a tiny v at the end of a line becomes its arrowhead, at either end", () => {
    const items: InkItem[] = [line("l1", 0, 0, 200, 0)];
    expect(headForLine(path([180, -14], [202, 1], [181, 15]), items)).toMatchObject({ id: "l1", head: 1, x2: 200 });
    expect(headForLine(path([18, -14], [-1, 0], [20, 13]), items)).toMatchObject({ id: "l1", head: 1, x1: 200, x2: 0 });
    expect(headForLine(path([100, -14], [120, 0], [100, 14]), items)).toBeNull(); // in the middle: just ink
    expect(headForLine(path([222, -14], [200, 0], [222, 14]), items)).toBeNull(); // opening the wrong way
    expect(headForLine(path([180, -14], [202, 1], [181, 15]), [line("l1", 0, 0, 200, 0, { head: 1 })])).toBeNull();
  });
});

describe("diagrams that hold together", () => {
  it("an arrow drawn near two boxes attaches to both and follows when one moves", () => {
    const a = box("a", 0, 0);
    const b = box("b", 300, 0);
    const l = attachLine(line("l", 108, 32, 290, 28, { head: 1 }), [a, b], 24);
    expect(l).toMatchObject({ from: "a", to: "b" });

    let items = reconnect([a, b, l]);
    const before = items[2] as LineItem;
    expect(before.x1).toBeCloseTo(105, 0); // just outside a's right edge
    expect(before.x2).toBeCloseTo(295, 0); // just outside b's left edge
    expect(before.y1).toBeCloseTo(30, 0);

    items = moveItems(items, new Set(["b"]), 0, 200);
    const after = items[2] as LineItem;
    expect(after.y2).toBeGreaterThan(150);
    expect(after.to).toBe("b");
    // It still touches the box it points at.
    const moved = items[1] as ShapeItem;
    expect(shapeAt([moved], after.x2, after.y2, 8)?.id).toBe("b");
  });

  it("works for every kind of shape and never produces broken numbers, even when shapes sit on top of each other", () => {
    for (const k of ["rect", "oval", "diamond", "triangle"] as const) {
      for (const [x, y] of [[200, 0], [0, 200], [-200, -150], [0, 0], [3, 1]] as [number, number][]) {
        const items = reconnect([box("a", 0, 0, 80, 60, k), box("b", x, y, 80, 60, k), line("l", 0, 0, 10, 10, { from: "a", to: "b" })]);
        const l = items[2] as LineItem;
        for (const v of [l.x1, l.y1, l.x2, l.y2]) expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it("lets go when the shape is erased, and keeps the line", () => {
    const items = reconnect([box("a", 0, 0), line("l", 100, 30, 300, 30, { from: "a", to: "gone" })]);
    expect(items[1]).not.toHaveProperty("to");
    expect(items[1]).toMatchObject({ from: "a", x2: 300, y2: 30 });
  });

  it("a line dragged away by itself lets go; a line inside one box is just a line", () => {
    const items = [box("a", 0, 0), box("b", 300, 0), line("l", 105, 30, 295, 30, { from: "a", to: "b" })];
    const moved = moveItems(items, new Set(["l"]), 0, 80)[2] as LineItem;
    expect(moved.from).toBeUndefined();
    expect(moved.y1).toBe(110);
    expect(attachLine(line("x", 20, 20, 80, 40), [box("a", 0, 0)], 10)).not.toHaveProperty("from");
  });

  it("what is written inside a box belongs to the box; what sticks out does not", () => {
    const items: InkItem[] = [
      box("a", 0, 0, 200, 120),
      makeStroke(path([20, 20], [60, 40]), { c: 0, w: 2, pen: false }),
      { t: "t", id: "words", x: 30, y: 60, text: "hi", c: 0, size: 18 },
      line("out", 150, 50, 400, 50),
    ];
    const inside = contentsOf(items, items[0] as ShapeItem);
    expect(inside.has(items[1]!.id)).toBe(true);
    expect(inside.has("words")).toBe(true);
    expect(inside.has("out")).toBe(false);
  });

  it("a box grows around its middle until its words fit", () => {
    const small = box("a", 100, 100, 60, 30);
    const grown = growToFit({ ...small, text: "a fairly long description of an idea that needs room" });
    expect(grown.h).toBeGreaterThan(small.h);
    expect(grown.y + grown.h / 2).toBeCloseTo(small.y + small.h / 2, 0);
    const roomy = box("a", 100, 100, 60, 40);
    expect(growToFit({ ...roomy, text: "ok" })).toEqual({ ...roomy, text: "ok" }); // already fits: untouched
    for (const k of ["oval", "diamond", "triangle"] as const) {
      const g = growToFit({ ...small, k, text: "Unbelievably long words" });
      expect(g.w).toBeGreaterThan(textWidth("Unbelievably", 16));
    }
  });
});

describe("touching things", () => {
  const items: InkItem[] = [box("big", 0, 0, 300, 300), box("small", 100, 100, 60, 60), line("l", 400, 0, 400, 200), { t: "t", id: "t", x: 500, y: 0, text: "hello", c: 0, size: 18 }];

  it("a tap picks the ink it lands on, else the smallest shape around it", () => {
    expect(itemAt(items, 130, 130, 8)?.id).toBe("small");
    expect(itemAt(items, 20, 150, 8)?.id).toBe("big");
    expect(itemAt(items, 404, 100, 8)?.id).toBe("l");
    expect(itemAt(items, 510, 10, 8)?.id).toBe("t");
    expect(itemAt(items, 450, 280, 8)).toBeNull();
  });

  it("the eraser removes only what it passes over, even when it moves fast", () => {
    expect([...erasedBy(items, 380, 100, 420, 100, 6)]).toEqual(["l"]);
    expect([...erasedBy(items, 350, -50, 470, 260, 6)]).toContain("l");
    expect(erasedBy(items, 200, 200, 210, 210, 6).size).toBe(0); // inside the big box but touching no ink
  });
});

describe("words, thumbnails and files", () => {
  it("wraps words without losing any", () => {
    const text = "The obstacle is the way and the way is long";
    const lines = wrapText(text, 90, 16);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(" ")).toBe(text);
    for (const l of lines) if (l.includes(" ")) expect(textWidth(l, 16)).toBeLessThanOrEqual(90);
  });

  it("collects the words on a drawing for search", () => {
    expect(wordsIn([{ ...box("a", 0, 0), text: "Idea\nfirst" }, { t: "t", id: "b", x: 0, y: 0, text: "why?", c: 0, size: 18 }, line("l", 0, 0, 1, 1)])).toBe("Idea first · why?");
  });

  it("the thumbnail is tiny, is valid path data, and stays inside its frame", () => {
    const r = rng(11);
    const many: InkItem[] = Array.from({ length: 300 }, (_, s) => makeStroke(Array.from({ length: 60 }, (_, i) => [s * 4 + i + r() * 3, (s % 20) * 30 + Math.sin(i / 4) * 14, 0.5] as Point), { c: 0, w: 4, pen: false }));
    for (const items of [many, [box("a", 0, 0), line("l", 100, 30, 300, 30, { head: 1 })] as InkItem[]]) {
      const d = makeThumb(items, itemsBox(items));
      expect(d.length).toBeGreaterThan(10);
      expect(d.length).toBeLessThanOrEqual(2400);
      expect(d).toMatch(/^[Ml\d\s-]+$/);
    }
    expect(makeThumb([], { x: 0, y: 0, w: 0, h: 0 })).toBe("");
  });

  it("an exported picture escapes what you typed", () => {
    const svg = toSvg([{ ...box("a", 0, 0), text: `<script>"&` }]);
    expect(svg).toContain("&lt;script&gt;&quot;&amp;");
    expect(svg).not.toContain("<script>");
  });

  it("an arrow's picture has a head, a line's doesn't", () => {
    expect(linePath(line("l", 0, 0, 100, 0)).match(/M/g)).toHaveLength(1);
    expect(linePath(line("l", 0, 0, 100, 0, { head: 1 })).match(/M/g)).toHaveLength(2);
  });

  it("reading stored items keeps the good ones and drops anything malformed", () => {
    const good = [box("a", 1, 2), line("l", 0, 0, 5, 5, { head: 1, from: "a" }), makeStroke(path([0, 0], [10, 10]), { c: 2, w: 4, pen: true }), { t: "t", id: "w", x: 0, y: 0, text: "x", c: 5, size: 18 }];
    expect(readItems(JSON.parse(JSON.stringify(good)))).toEqual(good);
    const bad = [null, 5, {}, { t: "b", id: "a" }, { ...box("ok", 0, 0), w: "wide" }, { ...box("../x", 0, 0) }, { ...line("l", 0, 0, 1, 1), x2: Infinity }, { t: "evil", id: "e" }, { t: "t", id: "t", x: 0, y: 0, text: 5 }];
    expect(readItems(bad)).toEqual([]);
    expect(readItems("nope")).toEqual([]);
    expect(readItems([{ ...box("c", 0, 0), c: 99 }])[0]!.c).toBe(0);
  });
});

describe("building a diagram quickly", () => {
  const start: ShapeItem = { t: "b", id: "start", k: "rect", x: 100, y: 100, w: 144, h: 56, c: 1, s: 2, text: "Wake up" };
  const shapesOf = (items: InkItem[]) => items.filter((i): i is ShapeItem => i.t === "b");
  const overlap = (a: ShapeItem, b: ShapeItem) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  it("\"Next\" adds a connected box below, in the same style, empty and ready for words", () => {
    const r = addNext([start], "start")!;
    const next = shapesOf(r.items).find((s) => s.id === r.id)!;
    expect(next).toMatchObject({ k: "rect", x: 100, w: 144, h: 56, c: 1 });
    expect(next.y).toBeGreaterThan(156);
    expect(next).not.toHaveProperty("text");
    const arrow = r.items.find((i): i is LineItem => i.t === "l")!;
    expect(arrow).toMatchObject({ head: 1, from: "start", to: r.id });
    expect(Math.round(arrow.x1)).toBe(172); // straight down the middle
    expect(Math.round(arrow.x2)).toBe(172);
    expect(arrow.y1).toBeGreaterThan(156);
    expect(arrow.y2).toBeLessThan(next.y);
  });

  it("a second \"Next\" from the same box branches instead of covering the first", () => {
    let items: InkItem[] = [start];
    for (let i = 0; i < 8; i++) items = addNext(items, "start")!.items;
    const all = shapesOf(items);
    expect(all).toHaveLength(9);
    for (const a of all) for (const b of all) if (a !== b) expect(overlap(a, b), `${a.id} / ${b.id}`).toBe(false);
  });

  it("a chain of steps stays in one straight column", () => {
    let items: InkItem[] = [start];
    let id = "start";
    for (let i = 0; i < 6; i++) ({ items, id } = addNext(items, id)!);
    expect(new Set(shapesOf(items).map((s) => s.x)).size).toBe(1);
    expect(addNext(items, "nope")).toBeNull();
  });

  it("copies keep their own arrows and never share ids", () => {
    const { items } = addNext([start], "start")!;
    const r = duplicateItems(items, new Set(items.map((i) => i.id)));
    expect(r.items).toHaveLength(6);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(6);
    const arrow = r.items.filter((i): i is LineItem => i.t === "l")[1]!;
    expect(r.ids.has(arrow.from!)).toBe(true);
    expect(r.ids.has(arrow.to!)).toBe(true);
    // Copying the arrow alone gives a free arrow.
    const only = duplicateItems(items, new Set([items.find((i) => i.t === "l")!.id]));
    expect(only.items[only.items.length - 1]).not.toHaveProperty("from");
  });

  it("making things bigger keeps their proportions, and arrows stay attached", () => {
    const stroke = makeStroke(Array.from({ length: 30 }, (_, i) => [i * 5, (i % 2) * 10, 0.5] as Point), { c: 0, w: 4, pen: true }) as StrokeItem;
    const before = itemBox(stroke);
    const [big] = scaleItems([stroke], new Set([stroke.id]), before.x, before.y, 2) as [StrokeItem];
    const after = itemBox(big);
    expect(after.w / before.w).toBeCloseTo(2, 1);
    expect(after.h / before.h).toBeCloseTo(2, 1);
    expect(big.w).toBe(8);

    const { items, id } = addNext([start], "start")!;
    const scaled = scaleItems(items, new Set([id]), 100, 204, 1.5);
    const arrow = scaled.find((i): i is LineItem => i.t === "l")!;
    const next = shapesOf(scaled).find((s) => s.id === id)!;
    expect(next.w).toBe(216);
    expect(arrow.y2).toBeLessThan(next.y + 1);
    // Never so small that the words fall out.
    const tiny = scaleItems([start], new Set(["start"]), 100, 100, 0.05)[0] as ShapeItem;
    expect(tiny.w).toBeGreaterThan(50);
  });

  it("nearly aligned boxes end up exactly aligned", () => {
    const a = onGrid({ ...start, x: 101.3, y: 98.2, w: 141, h: 55 });
    const b = onGrid({ ...start, x: 102.9, y: 201.7, w: 146, h: 57 });
    expect(a.x).toBe(b.x);
    expect(a.w).toBe(b.w);
  });
});
