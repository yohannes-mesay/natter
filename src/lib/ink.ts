import { getStroke } from "perfect-freehand";

/**
 * Drawings, without the screen: the data format, the geometry, and the "make it neat" shape recognition.
 * Everything here is plain functions, so the browser, the server (for exports) and the tests share one truth.
 *
 * All coordinates are "paper pixels": 1 unit is 1 CSS pixel when the board is at 100%.
 */

export type ShapeKind = "rect" | "oval" | "diamond" | "triangle";

/** A pen stroke. `p` holds the points relative to (x, y), packed by `packPoints`. */
export interface StrokeItem {
  t: "s";
  id: string;
  x: number;
  y: number;
  p: string;
  c: number;
  w: number;
  /** Drawn with a real pen, so `p` also carries pressure. */
  pen?: 1;
}
/** A neat shape, optionally with words in it. */
export interface ShapeItem {
  t: "b";
  id: string;
  k: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  c: number;
  s: number;
  text?: string;
}
/** A straight line or arrow. `from` / `to` are the shapes its ends are attached to. */
export interface LineItem {
  t: "l";
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  c: number;
  s: number;
  head?: 1;
  from?: string;
  to?: string;
}
/** Words placed anywhere on the drawing. (x, y) is the top left corner. */
export interface TextItem {
  t: "t";
  id: string;
  x: number;
  y: number;
  text: string;
  c: number;
  size: number;
}
export type InkItem = StrokeItem | ShapeItem | LineItem | TextItem;

/** [x, y, pressure 0..1] */
export type Point = [number, number, number];
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Names match the CSS variables --ink-0 … --ink-5, so a drawing follows the light and dark themes. */
export const COLOR_NAMES = ["Ink", "Blue", "Red", "Green", "Amber", "Violet"] as const;
export const WIDTHS = [2, 4, 8] as const;
export const LABEL_SIZE = 16;
export const TEXT_SIZE = 18;
export const MAX_ITEMS = 5000;

const round = (n: number, places = 1) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(bx - ax, by - ay);

/** A short random id (collisions would need billions of drawings on one page). */
export function newInkId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let s = "";
  for (const b of bytes) s += (b % 36).toString(36);
  return s;
}

// ───────────────────────── packing points ─────────────────────────
// The same variable-length base64 that source maps use: small steps take one character, so a
// handwritten word is a few hundred bytes instead of a few thousand.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((ch, i) => [ch, i]));
const GRID = 4; // quarter-pixel precision, so writing small while zoomed in stays smooth
const PRESSURE_STEPS = 15;

function packInt(n: number): string {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = "";
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v) digit |= 32;
    out += B64[digit];
  } while (v);
  return out;
}

function* unpackInts(s: string): Generator<number> {
  let value = 0;
  let shift = 0;
  for (const ch of s) {
    const digit = B64_INDEX.get(ch);
    if (digit === undefined) return; // damaged data: keep what was readable
    value |= (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      if (shift > 30) return;
      continue;
    }
    yield value & 1 ? -(value >>> 1) : value >>> 1;
    value = 0;
    shift = 0;
  }
}

/** Points relative to the first one. Pressure is only kept for a real pen. */
export function packPoints(points: Point[], withPressure: boolean): { x: number; y: number; p: string } {
  const x0 = round(points[0]?.[0] ?? 0, 2);
  const y0 = round(points[0]?.[1] ?? 0, 2);
  let px = 0;
  let py = 0;
  let pp = 0;
  let p = "";
  for (const [x, y, pressure] of points) {
    const gx = Math.round((x - x0) * GRID);
    const gy = Math.round((y - y0) * GRID);
    p += packInt(gx - px) + packInt(gy - py);
    px = gx;
    py = gy;
    if (withPressure) {
      const gp = Math.round(clamp(pressure, 0, 1) * PRESSURE_STEPS);
      p += packInt(gp - pp);
      pp = gp;
    }
  }
  return { x: x0, y: y0, p };
}

/** The stroke's points relative to its own (x, y). */
export function unpackPoints(s: Pick<StrokeItem, "p" | "pen">): Point[] {
  const out: Point[] = [];
  const per = s.pen ? 3 : 2;
  let x = 0;
  let y = 0;
  let p = 0;
  const buf: number[] = [];
  for (const n of unpackInts(s.p)) {
    buf.push(n);
    if (buf.length < per) continue;
    x += buf[0]!;
    y += buf[1]!;
    if (s.pen) p += buf[2]!;
    out.push([x / GRID, y / GRID, s.pen ? clamp(p / PRESSURE_STEPS, 0, 1) : 0.5]);
    buf.length = 0;
  }
  return out;
}

/** Drops points closer together than `min`, always keeping the first and last. */
export function thinPoints(points: Point[], min: number): Point[] {
  const out: Point[] = [];
  for (const pt of points) {
    const last = out[out.length - 1];
    if (!last || dist(last[0], last[1], pt[0], pt[1]) >= min) out.push(pt);
  }
  const end = points[points.length - 1];
  if (end && out[out.length - 1] !== end) {
    if (out.length > 1 && dist(out[out.length - 1]![0], out[out.length - 1]![1], end[0], end[1]) < min / 2) out.pop();
    out.push(end);
  }
  return out;
}

export function makeStroke(points: Point[], style: { c: number; w: number; pen: boolean; zoom?: number }): StrokeItem {
  const { x, y, p } = packPoints(thinPoints(points, 2 / (style.zoom ?? 1)), style.pen);
  return { t: "s", id: newInkId(), x, y, p, c: style.c, w: round(style.w, 2), ...(style.pen ? { pen: 1 as const } : {}) };
}

// ───────────────────────── outlines ─────────────────────────

/** The filled outline of a pen stroke, as an SVG path. */
export function strokePath(points: Point[], w: number, pen: boolean, finished = true): string {
  const outline = getStroke(points, {
    size: w * (pen ? 1.7 : 1.35),
    thinning: pen ? 0.6 : 0.35,
    smoothing: 0.5,
    streamline: 0.4,
    simulatePressure: !pen,
    last: finished,
  });
  if (outline.length < 3) return "";
  const n = (v: number) => round(v, 1);
  let d = `M${n(outline[0]![0]!)} ${n(outline[0]![1]!)}Q`;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i] as [number, number];
    const [x1, y1] = outline[(i + 1) % outline.length] as [number, number];
    d += `${n(x0)} ${n(y0)} ${n((x0 + x1) / 2)} ${n((y0 + y1) / 2)} `;
  }
  return `${d.trimEnd()}Z`;
}

export function shapePath(s: Pick<ShapeItem, "k" | "x" | "y" | "w" | "h">): string {
  const { x, y, w, h } = s;
  const n = (v: number) => round(v, 1);
  switch (s.k) {
    case "oval": {
      const rx = w / 2;
      const ry = h / 2;
      return `M${n(x)} ${n(y + ry)}A${n(rx)} ${n(ry)} 0 1 1 ${n(x + w)} ${n(y + ry)}A${n(rx)} ${n(ry)} 0 1 1 ${n(x)} ${n(y + ry)}Z`;
    }
    case "diamond":
      return `M${n(x + w / 2)} ${n(y)}L${n(x + w)} ${n(y + h / 2)}L${n(x + w / 2)} ${n(y + h)}L${n(x)} ${n(y + h / 2)}Z`;
    case "triangle":
      return `M${n(x + w / 2)} ${n(y)}L${n(x + w)} ${n(y + h)}L${n(x)} ${n(y + h)}Z`;
    default: {
      const r = Math.min(10, w / 4, h / 4);
      return (
        `M${n(x + r)} ${n(y)}H${n(x + w - r)}Q${n(x + w)} ${n(y)} ${n(x + w)} ${n(y + r)}V${n(y + h - r)}` +
        `Q${n(x + w)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)}H${n(x + r)}Q${n(x)} ${n(y + h)} ${n(x)} ${n(y + h - r)}V${n(y + r)}Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)}Z`
      );
    }
  }
}

/** The two short strokes of an arrowhead at (x2, y2). */
function headPoints(l: Pick<LineItem, "x1" | "y1" | "x2" | "y2" | "s">): [number, number][] {
  const len = dist(l.x1, l.y1, l.x2, l.y2);
  const size = Math.min(9 + l.s * 2.2, len * 0.5);
  const a = Math.atan2(l.y2 - l.y1, l.x2 - l.x1);
  const wing = (spread: number): [number, number] => [l.x2 - size * Math.cos(a + spread), l.y2 - size * Math.sin(a + spread)];
  return [wing(0.5), [l.x2, l.y2], wing(-0.5)];
}

export function linePath(l: Pick<LineItem, "x1" | "y1" | "x2" | "y2" | "s" | "head">): string {
  const n = (v: number) => round(v, 1);
  let d = `M${n(l.x1)} ${n(l.y1)}L${n(l.x2)} ${n(l.y2)}`;
  if (l.head) {
    const [a, tip, b] = headPoints(l);
    d += `M${n(a![0])} ${n(a![1])}L${n(tip![0])} ${n(tip![1])}L${n(b![0])} ${n(b![1])}`;
  }
  return d;
}

// ───────────────────────── words on a drawing ─────────────────────────
// Widths are estimated rather than measured, so the phone, the server and the tests always break
// lines in the same places. The estimate errs on the wide side.

function charWidth(ch: string): number {
  if (/[iljtfrI.,:;'|!()[\]`]/.test(ch)) return 0.34;
  if (/[mwMW@%]/.test(ch)) return 0.88;
  if (/[A-Z0-9&#$?]/.test(ch)) return 0.64;
  if (ch === " ") return 0.26;
  return ch.charCodeAt(0) < 0x250 ? 0.54 : 1; // scripts such as Ge'ez or Chinese are wider
}

export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += charWidth(ch);
  return w * size;
}

export function wrapText(text: string, maxWidth: number, size: number): string[] {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    let line = "";
    for (const word of raw.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || textWidth(candidate, size) <= maxWidth) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

const LINE_H = 1.3;

/** How much of a shape's box its words may use: a circle or diamond has less room than a rectangle. */
function labelRoom(k: ShapeKind): { fx: number; fy: number; cy: number } {
  switch (k) {
    case "oval":
      return { fx: 0.74, fy: 0.72, cy: 0.5 };
    case "diamond":
      return { fx: 0.56, fy: 0.52, cy: 0.5 };
    case "triangle":
      return { fx: 0.5, fy: 0.46, cy: 0.68 };
    default:
      return { fx: 1, fy: 1, cy: 0.5 };
  }
}

/** A shape grows (around its middle) until its words fit inside it. It never shrinks. */
export function growToFit(s: ShapeItem): ShapeItem {
  if (!s.text?.trim()) return s;
  const room = labelRoom(s.k);
  const pad = 14;
  const longest = Math.max(...s.text.split(/\s+/).map((word) => textWidth(word, LABEL_SIZE)), 0);
  const w = Math.max(s.w, (longest + pad) / room.fx);
  const lines = wrapText(s.text, w * room.fx - pad, LABEL_SIZE).length;
  const h = Math.max(s.h, (lines * LABEL_SIZE * LINE_H + pad) / room.fy);
  if (w === s.w && h === s.h) return s;
  return { ...s, x: round(s.x - (w - s.w) / 2), y: round(s.y - (h - s.h) / 2), w: round(w), h: round(h) };
}

// ───────────────────────── what to paint ─────────────────────────

export type Paint =
  | { kind: "fill"; d: string; dx: number; dy: number; c: number }
  | { kind: "line"; d: string; c: number; w: number }
  | { kind: "text"; x: number; y: number; text: string; size: number; c: number; middle: boolean };

/** Every item as simple paint steps. The canvas, the page, the export and the thumbnail all use these. */
export function paintSteps(item: InkItem): Paint[] {
  switch (item.t) {
    case "s":
      return [{ kind: "fill", d: strokePath(unpackPoints(item), item.w, Boolean(item.pen)), dx: item.x, dy: item.y, c: item.c }];
    case "l":
      return [{ kind: "line", d: linePath(item), c: item.c, w: item.s }];
    case "t":
      return item.text.split("\n").map((text, i) => ({
        kind: "text" as const,
        x: item.x,
        y: item.y + item.size * (0.95 + i * LINE_H),
        text,
        size: item.size,
        c: item.c,
        middle: false,
      }));
    case "b": {
      const steps: Paint[] = [{ kind: "line", d: shapePath(item), c: item.c, w: item.s }];
      if (item.text?.trim()) {
        const room = labelRoom(item.k);
        const lines = wrapText(item.text, item.w * room.fx - 14, LABEL_SIZE);
        const top = item.y + item.h * room.cy - (lines.length * LABEL_SIZE * LINE_H) / 2;
        lines.forEach((text, i) =>
          steps.push({ kind: "text", x: item.x + item.w / 2, y: top + LABEL_SIZE * (0.98 + i * LINE_H), text, size: LABEL_SIZE, c: item.c, middle: true }),
        );
      }
      return steps;
    }
  }
}

// ───────────────────────── geometry of items ─────────────────────────

export function textBox(t: TextItem): Box {
  const lines = t.text.split("\n");
  return { x: t.x, y: t.y, w: Math.max(...lines.map((l) => textWidth(l, t.size)), t.size / 2), h: lines.length * t.size * LINE_H };
}

export function itemBox(item: InkItem): Box {
  switch (item.t) {
    case "b":
      return { x: item.x, y: item.y, w: item.w, h: item.h };
    case "l": {
      const pts: [number, number][] = [[item.x1, item.y1], [item.x2, item.y2], ...(item.head ? headPoints(item) : [])];
      return boxOf(pts);
    }
    case "t":
      return textBox(item);
    case "s": {
      const b = boxOf(unpackPoints(item).map(([x, y]) => [x + item.x, y + item.y]));
      const m = item.w;
      return { x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m };
    }
  }
}

function boxOf(pts: [number, number][]): Box {
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The area that holds everything, with a little air around it. */
export function itemsBox(items: InkItem[], pad = 12): Box {
  if (!items.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const it of items) {
    const b = itemBox(it);
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: Math.floor(x0 - pad), y: Math.floor(y0 - pad), w: Math.ceil(x1 - x0 + 2 * pad), h: Math.ceil(y1 - y0 + 2 * pad) };
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  return dist(px, py, ax + t * dx, ay + t * dy);
}

function insideShape(s: ShapeItem, x: number, y: number): boolean {
  if (x < s.x || y < s.y || x > s.x + s.w || y > s.y + s.h) return false;
  const u = (x - s.x) / (s.w || 1);
  const v = (y - s.y) / (s.h || 1);
  switch (s.k) {
    case "oval":
      return (u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25;
    case "diamond":
      return Math.abs(u - 0.5) + Math.abs(v - 0.5) <= 0.5;
    case "triangle":
      return Math.abs(u - 0.5) <= v / 2;
    default:
      return true;
  }
}

/** Points along the outline of a shape. */
export function outlinePoints(s: Pick<ShapeItem, "k" | "x" | "y" | "w" | "h">, count = 72): [number, number][] {
  if (s.k === "oval") {
    return Array.from({ length: count }, (_, i) => {
      const a = (i / count) * 2 * Math.PI;
      return [s.x + s.w / 2 + (s.w / 2) * Math.cos(a), s.y + s.h / 2 + (s.h / 2) * Math.sin(a)];
    });
  }
  const corners = cornersOf(s);
  const out: [number, number][] = [];
  const per = Math.max(1, Math.round(count / corners.length));
  corners.forEach(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!;
    for (let j = 0; j < per; j++) out.push([ax + ((bx - ax) * j) / per, ay + ((by - ay) * j) / per]);
  });
  return out;
}

function cornersOf(s: Pick<ShapeItem, "k" | "x" | "y" | "w" | "h">): [number, number][] {
  const { x, y, w, h } = s;
  if (s.k === "diamond") return [[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]];
  if (s.k === "triangle") return [[x + w / 2, y], [x + w, y + h], [x, y + h]];
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

/** How far a point is from an item's ink (0 = touching it). */
export function distanceTo(item: InkItem, x: number, y: number): number {
  switch (item.t) {
    case "l":
      return segmentDistance(x, y, item.x1, item.y1, item.x2, item.y2);
    case "t": {
      const b = textBox(item);
      return Math.hypot(Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h));
    }
    case "b": {
      const pts = outlinePoints(item);
      let best = Infinity;
      pts.forEach(([ax, ay], i) => {
        const [bx, by] = pts[(i + 1) % pts.length]!;
        best = Math.min(best, segmentDistance(x, y, ax, ay, bx, by));
      });
      return best;
    }
    case "s": {
      const pts = unpackPoints(item);
      let best = pts.length === 1 ? dist(x, y, item.x + pts[0]![0], item.y + pts[0]![1]) : Infinity;
      for (let i = 1; i < pts.length; i++) {
        best = Math.min(best, segmentDistance(x, y, item.x + pts[i - 1]![0], item.y + pts[i - 1]![1], item.x + pts[i]![0], item.y + pts[i]![1]));
      }
      return Math.max(0, best - item.w / 2);
    }
  }
}

/** The shape under a point: the smallest one, so a box inside a box can be reached. */
export function shapeAt(items: InkItem[], x: number, y: number, reach = 0): ShapeItem | null {
  let best: ShapeItem | null = null;
  for (const it of items) {
    if (it.t !== "b") continue;
    if (!insideShape(it, x, y) && (reach === 0 || distanceTo(it, x, y) > reach)) continue;
    if (!best || it.w * it.h <= best.w * best.h) best = it;
  }
  return best;
}

/** What a tap at this point means: ink first (topmost), then the shape it is inside. */
export function itemAt(items: InkItem[], x: number, y: number, reach: number): InkItem | null {
  let best: InkItem | null = null;
  let bestD = reach;
  for (let i = items.length - 1; i >= 0; i--) {
    const d = distanceTo(items[i]!, x, y);
    if (d < bestD) {
      best = items[i]!;
      bestD = d;
    }
  }
  return best ?? shapeAt(items, x, y);
}

/** Items the eraser touched while moving from (ax, ay) to (bx, by). */
export function erasedBy(items: InkItem[], ax: number, ay: number, bx: number, by: number, r: number): Set<string> {
  const hit = new Set<string>();
  const steps = Math.max(1, Math.ceil(dist(ax, ay, bx, by) / Math.max(2, r / 2)));
  for (const it of items) {
    const b = itemBox(it);
    if (Math.max(ax, bx) + r < b.x || Math.min(ax, bx) - r > b.x + b.w || Math.max(ay, by) + r < b.y || Math.min(ay, by) - r > b.y + b.h) continue;
    for (let i = 0; i <= steps; i++) {
      if (distanceTo(it, ax + ((bx - ax) * i) / steps, ay + ((by - ay) * i) / steps) <= r) {
        hit.add(it.id);
        break;
      }
    }
  }
  return hit;
}

/** Everything drawn completely inside a shape. Moving a box takes its contents along, like a real sticky note. */
export function contentsOf(items: InkItem[], shape: ShapeItem): Set<string> {
  const inside = new Set<string>();
  for (const it of items) {
    if (it.id === shape.id) continue;
    if (it.t === "l" && (it.from || it.to)) continue; // attached lines follow by themselves
    const b = itemBox(it);
    if (b.x >= shape.x - 2 && b.y >= shape.y - 2 && b.x + b.w <= shape.x + shape.w + 2 && b.y + b.h <= shape.y + shape.h + 2) inside.add(it.id);
  }
  return inside;
}

// ───────────────────────── arrows that stay attached ─────────────────────────

const GAP = 5; // air between an arrow's end and the shape it points at

function edgePoint(s: ShapeItem, tx: number, ty: number): [number, number] {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h * (s.k === "triangle" ? 0.6 : 0.5);
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [cx, cy];
  const rx = s.w / 2;
  const ry = s.h / 2;
  let k: number;
  switch (s.k) {
    case "oval":
      k = 1 / Math.hypot(dx / rx, dy / ry);
      break;
    case "diamond":
      k = 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry);
      break;
    case "triangle": {
      k = Infinity;
      const c = cornersOf(s);
      c.forEach(([ax, ay], i) => {
        const [bx, by] = c[(i + 1) % c.length]!;
        const ex = bx - ax;
        const ey = by - ay;
        const det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-9) return;
        const t = ((ax - cx) * ey - (ay - cy) * ex) / det;
        const u = ((ax - cx) * dy - (ay - cy) * dx) / det;
        if (t > 0 && u >= 0 && u <= 1) k = Math.min(k, t);
      });
      if (!Number.isFinite(k)) k = 0;
      break;
    }
    default:
      k = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  }
  const reach = k * len + GAP;
  return [cx + (dx / len) * reach, cy + (dy / len) * reach];
}

const centre = (s: ShapeItem): [number, number] => [s.x + s.w / 2, s.y + s.h * (s.k === "triangle" ? 0.6 : 0.5)];

/** Re-aims every attached line at its shapes, and lets go of shapes that no longer exist. */
export function reconnect(items: InkItem[]): InkItem[] {
  if (!items.some((i) => i.t === "l" && (i.from || i.to))) return items;
  const shapes = new Map(items.filter((i): i is ShapeItem => i.t === "b").map((s) => [s.id, s]));
  return items.map((it) => {
    if (it.t !== "l" || (!it.from && !it.to)) return it;
    const from = it.from ? shapes.get(it.from) : undefined;
    const to = it.to ? shapes.get(it.to) : undefined;
    let { x1, y1, x2, y2 } = it;
    if (from) [x1, y1] = edgePoint(from, ...(to ? centre(to) : ([x2, y2] as [number, number])));
    if (to) [x2, y2] = edgePoint(to, ...(from ? centre(from) : ([it.x1, it.y1] as [number, number])));
    const next: LineItem = { ...it, x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) };
    if (!from) delete next.from;
    if (!to) delete next.to;
    return next.x1 === it.x1 && next.y1 === it.y1 && next.x2 === it.x2 && next.y2 === it.y2 && next.from === it.from && next.to === it.to ? it : next;
  });
}

/** Attaches a line's ends to shapes they touch or nearly touch. */
export function attachLine(line: LineItem, items: InkItem[], reach: number): LineItem {
  const from = shapeAt(items, line.x1, line.y1, reach);
  const to = shapeAt(items, line.x2, line.y2, reach);
  if (from && to && from.id === to.id) return line; // a line drawn inside one box is just a line
  return { ...line, ...(from ? { from: from.id } : {}), ...(to ? { to: to.id } : {}) };
}

export function moveItems(items: InkItem[], ids: Set<string>, dx: number, dy: number): InkItem[] {
  return reconnect(
    items.map((it) => {
      if (!ids.has(it.id)) return it;
      if (it.t === "l") {
        // A line pulled away on its own lets go of shapes that aren't moving with it.
        const next: LineItem = { ...it, x1: round(it.x1 + dx), y1: round(it.y1 + dy), x2: round(it.x2 + dx), y2: round(it.y2 + dy) };
        if (next.from && !ids.has(next.from)) delete next.from;
        if (next.to && !ids.has(next.to)) delete next.to;
        return next;
      }
      return { ...it, x: round(it.x + dx, 2), y: round(it.y + dy, 2) };
    }),
  );
}

/** Makes things bigger or smaller around the point (ox, oy). Attached arrows follow. */
export function scaleItems(items: InkItem[], ids: Set<string>, ox: number, oy: number, f: number): InkItem[] {
  const X = (x: number) => round(ox + (x - ox) * f, 2);
  const Y = (y: number) => round(oy + (y - oy) * f, 2);
  return reconnect(
    items.map((it) => {
      if (!ids.has(it.id)) return it;
      switch (it.t) {
        case "s": {
          const packed = packPoints(unpackPoints(it).map(([x, y, p]) => [X(x + it.x), Y(y + it.y), p] as Point), Boolean(it.pen));
          return { ...it, ...packed, w: round(clamp(it.w * f, 0.5, 40), 2) };
        }
        case "b":
          return growToFit({ ...it, x: X(it.x), y: Y(it.y), w: round(Math.max(12, it.w * f)), h: round(Math.max(12, it.h * f)) });
        case "l":
          return { ...it, x1: X(it.x1), y1: Y(it.y1), x2: X(it.x2), y2: Y(it.y2) };
        case "t":
          return { ...it, x: X(it.x), y: Y(it.y), size: round(clamp(it.size * f, 8, 160)) };
      }
    }),
  );
}

const SNAP = 8;
/** Puts a neat shape on an invisible 8-pixel grid, so boxes drawn near each other line up. */
export function onGrid(s: ShapeItem): ShapeItem {
  const g = (v: number) => Math.round(v / SNAP) * SNAP;
  return { ...s, x: g(s.x), y: g(s.y), w: Math.max(SNAP * 2, g(s.w)), h: Math.max(SNAP * 2, g(s.h)) };
}

/** Copies things a little to the side. Arrows between copied shapes join the copies. */
export function duplicateItems(items: InkItem[], ids: Set<string>, by = 24): { items: InkItem[]; ids: Set<string> } {
  const renamed = new Map([...ids].map((id) => [id, newInkId()]));
  const copies = items
    .filter((it) => ids.has(it.id))
    .map((it): InkItem => {
      const id = renamed.get(it.id)!;
      if (it.t !== "l") return { ...it, id, x: it.x + by, y: it.y + by };
      const { from, to, ...rest } = it;
      const a = from && renamed.get(from);
      const b = to && renamed.get(to);
      return { ...rest, id, x1: it.x1 + by, y1: it.y1 + by, x2: it.x2 + by, y2: it.y2 + by, ...(a ? { from: a } : {}), ...(b ? { to: b } : {}) };
    });
  return { items: reconnect([...items, ...copies]), ids: new Set(copies.map((c) => c.id)) };
}

/**
 * "Next": adds the following step of a diagram, a shape like this one with an arrow leading to it.
 * It goes below if there is room, otherwise beside what is already there.
 */
export function addNext(items: InkItem[], fromId: string): { items: InkItem[]; id: string } | null {
  const from = items.find((i): i is ShapeItem => i.t === "b" && i.id === fromId);
  if (!from) return null;
  const gapY = 48;
  const gapX = 40;
  const shapes = items.filter((i): i is ShapeItem => i.t === "b");
  const free = (x: number, y: number) =>
    !shapes.some((s) => s.id !== from.id && x < s.x + s.w + 12 && x + from.w + 12 > s.x && y < s.y + s.h + 12 && y + from.h + 12 > s.y);
  const below = from.y + from.h + gapY;
  const step = from.w + gapX;
  const spots: [number, number][] = [
    [from.x, below],
    [from.x + step, below],
    [from.x - step, below],
    [from.x + step, from.y],
    [from.x + 2 * step, below],
    [from.x - 2 * step, below],
  ];
  const [x, y] = spots.find(([sx, sy]) => free(sx, sy)) ?? [from.x, Math.max(...shapes.map((s) => s.y + s.h)) + gapY];
  const { text: _text, ...like } = from;
  const next: ShapeItem = { ...like, id: newInkId(), x, y };
  const arrow: LineItem = { t: "l", id: newInkId(), x1: 0, y1: 0, x2: 0, y2: 0, c: from.c, s: from.s, head: 1, from: from.id, to: next.id };
  return { items: reconnect([...items, next, arrow]), id: next.id };
}

// ───────────────────────── "make it neat" ─────────────────────────

export type Neat =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; head: boolean }
  | ({ kind: "shape"; k: ShapeKind } & Box);

type XY = [number, number];

function pathLength(pts: XY[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(...pts[i - 1]!, ...pts[i]!);
  return l;
}

/** `count` points evenly spaced along the path. */
function resample(pts: XY[], count: number): XY[] {
  const total = pathLength(pts);
  if (total === 0) return [pts[0]!];
  const step = total / (count - 1);
  const out: XY[] = [pts[0]!];
  let walked = 0;
  for (let i = 1; i < pts.length && out.length < count - 1; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    const seg = dist(ax, ay, bx, by);
    while (seg > 0 && walked + seg >= step * out.length && out.length < count - 1) {
      const t = (step * out.length - walked) / seg;
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
    }
    walked += seg;
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/** Ramer–Douglas–Peucker: the few corners that describe the path. */
export function simplify(pts: XY[], eps: number): XY[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(...pts[i]!, ...pts[a]!, ...pts[b]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > eps && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** The angle (0..180°) you turn at b when walking a → b → c. 180 means doubling straight back. */
function turn(a: XY, b: XY, c: XY): number {
  const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
  const d = Math.abs(a2 - a1) % (2 * Math.PI);
  return ((d > Math.PI ? 2 * Math.PI - d : d) * 180) / Math.PI;
}

/** Nearly level or upright lines become exactly level or upright. */
export function straighten(x1: number, y1: number, x2: number, y2: number): XY {
  const deg = Math.abs((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI);
  if (deg < 7 || deg > 173) return [x2, y1];
  if (Math.abs(deg - 90) < 7) return [x1, y2];
  return [x2, y2];
}

/** Squared distance from a point to a closed or open run of points. Plain loops: this is the hot path. */
function toPolyline2(x: number, y: number, pts: XY[], closed: boolean): number {
  let best = Infinity;
  const n = pts.length;
  for (let i = closed ? 0 : 1; i < n; i++) {
    const a = pts[i === 0 ? n - 1 : i - 1]!;
    const b = pts[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((x - a[0]) * dx + (y - a[1]) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = x - a[0] - t * dx;
    const ey = y - a[1] - t * dy;
    const d = ex * ex + ey * ey;
    if (d < best) best = d;
  }
  return best;
}

/** Mean distance between the stroke and a candidate outline, measured both ways, relative to its size. */
function misfit(stroke: XY[], k: ShapeKind, b: Box): number {
  const outline = outlinePoints({ k, ...b });
  let there = 0;
  for (const p of stroke) there += Math.sqrt(toPolyline2(p[0], p[1], outline, true));
  let back = 0;
  for (const p of outline) back += Math.sqrt(toPolyline2(p[0], p[1], stroke, false));
  return (there / stroke.length + back / outline.length) / 2 / ((b.w + b.h) / 4);
}

/** How many degrees the pen turned in total. Once round a shape is about 360, a "6" or a spiral is far more. */
function turned(pts: XY[]): number {
  let sum = 0;
  for (let i = 2; i < pts.length; i++) {
    const [a, b, c] = [pts[i - 2]!, pts[i - 1]!, pts[i]!];
    let d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    sum += d;
  }
  return (Math.abs(sum) * 180) / Math.PI;
}

/** Cuts the little hooks off the ends of a closed outline, where the pen overshot its own start. */
function trimHooks(pts: XY[]): XY[] {
  const n = pts.length;
  const span = Math.floor(n * 0.22);
  let best = dist(...pts[0]!, ...pts[n - 1]!);
  let from = 0;
  let to = n - 1;
  for (let i = 0; i < span; i++) {
    for (let j = n - 1; j > n - 1 - span; j--) {
      const d = dist(...pts[i]!, ...pts[j]!) + (i + (n - 1 - j)) * 0.02; // prefer cutting less
      if (d < best) {
        best = d;
        from = i;
        to = j;
      }
    }
  }
  return pts.slice(from, to + 1);
}

/**
 * Turns a rough stroke into the line, arrow or shape it was meant to be, or null if it is just ink.
 * `sure` is for when the person explicitly asked (paused at the end of the stroke): a little more forgiving.
 */
export function recognize(points: Point[], sure = false): Neat | null {
  const raw = points.map(([x, y]) => [x, y] as XY);
  if (raw.length < 2) return null;
  const length = pathLength(raw);
  if (length < 16) return null;
  const pts = resample(raw, 80);
  const all = boxOf(pts);
  const diag = Math.hypot(all.w, all.h);
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;

  // 1. A line: the path barely leaves the straight way from start to end.
  const chord = dist(...first, ...last);
  const bow = Math.max(...pts.map((p) => segmentDistance(...p, ...first, ...last)));
  if (chord > length * 0.86 && bow < chord * (sure ? 0.12 : 0.08)) {
    const [x2, y2] = straighten(...first, ...last);
    return { kind: "line", x1: round(first[0]), y1: round(first[1]), x2: round(x2), y2: round(y2), head: false };
  }

  // 2. An arrow in one go: a long straight shaft, then a short hook or zigzag folding back from its tip.
  const corners = simplify(raw, diag * 0.055);
  if (corners.length >= 3 && corners.length <= 6) {
    const [tail, tip, ...rest] = corners as [XY, XY, ...XY[]];
    const shaft = dist(...tail, ...tip);
    const hook = pathLength([tip, ...rest]);
    const near = rest.every((p) => dist(...p, ...tip) < shaft * 0.5);
    if (near && hook < shaft * 1.5 && hook > shaft * 0.08 && turn(tail, tip, rest[0]!) > 100 && chord > shaft * 0.45) {
      const [x2, y2] = straighten(...tail, ...tip);
      return { kind: "line", x1: round(tail[0]), y1: round(tail[1]), x2: round(x2), y2: round(y2), head: true };
    }
  }

  // 3. A closed outline: try each shape on for size and take the one that fits best.
  const loop = trimHooks(pts);
  const gap = dist(...loop[0]!, ...loop[loop.length - 1]!);
  const b = boxOf(loop);
  if (gap > pathLength(loop) * (sure ? 0.2 : 0.14) || Math.min(b.w, b.h) < diag * 0.12) return null;
  const round360 = turned(resample(raw, 40));
  if (round360 > 480 || round360 < 200) return null; // a 6, a spiral or a scribble goes round more than once

  let best: { k: ShapeKind; score: number } | null = null;
  for (const k of ["rect", "oval", "diamond", "triangle"] as const) {
    const score = misfit(loop, k, b);
    if (!best || score < best.score) best = { k, score };
  }
  if (!best || best.score > (sure ? 0.15 : 0.11)) return null;

  let { x, y, w, h } = b;
  if (Math.abs(w - h) < Math.max(w, h) * 0.14) {
    const side = (w + h) / 2; // nearly square means square
    x += (w - side) / 2;
    y += (h - side) / 2;
    w = h = side;
  }
  return { kind: "shape", k: best.k, x: round(x), y: round(y), w: round(w), h: round(h) };
}

/** A small "v" drawn at the end of a line is its arrowhead. Returns the line, pointing the right way. */
export function headForLine(points: Point[], items: InkItem[]): LineItem | null {
  const raw = points.map(([x, y]) => [x, y] as XY);
  const length = pathLength(raw);
  if (length < 10 || length > 130) return null;
  const b = boxOf(raw);
  const c = simplify(raw, Math.hypot(b.w, b.h) * 0.16);
  if (c.length !== 3) return null;
  const [a, tip, d] = c as [XY, XY, XY];
  if (turn(a, tip, d) < 60) return null;
  for (let i = items.length - 1; i >= 0; i--) {
    const l = items[i]!;
    if (l.t !== "l" || l.head) continue;
    const len = dist(l.x1, l.y1, l.x2, l.y2);
    if (length > len * 1.6) continue;
    for (const flipped of [false, true]) {
      const end: XY = flipped ? [l.x1, l.y1] : [l.x2, l.y2];
      const other: XY = flipped ? [l.x2, l.y2] : [l.x1, l.y1];
      if (dist(...tip, ...end) > 18) continue;
      const back = Math.atan2(other[1] - tip[1], other[0] - tip[0]);
      const ok = [a, d].every((p) => {
        const off = Math.abs(Math.atan2(p[1] - tip[1], p[0] - tip[0]) - back) % (2 * Math.PI);
        return (off > Math.PI ? 2 * Math.PI - off : off) < 1.35;
      });
      if (!ok) continue;
      if (!flipped) return { ...l, head: 1 };
      const { from, to, ...rest } = l;
      return { ...rest, x1: l.x2, y1: l.y2, x2: l.x1, y2: l.y1, head: 1, ...(to ? { from: to } : {}), ...(from ? { to: from } : {}) };
    }
  }
  return null;
}

// ───────────────────────── reading stored data safely ─────────────────────────

const num = (v: unknown, lo = -1e6, hi = 1e6): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const colour = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < COLOR_NAMES.length ? (v as number) : 0);
const okId = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9]{1,24}$/.test(v);

/** Keeps only well-formed items, so a damaged or hand-edited backup can never break a page. */
export function readItems(raw: unknown): InkItem[] {
  if (!Array.isArray(raw)) return [];
  const out: InkItem[] = [];
  for (const r of raw.slice(0, MAX_ITEMS) as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || !okId(r.id)) continue;
    const id = r.id;
    const c = colour(r.c);
    const x = num(r.x);
    const y = num(r.y);
    if (r.t === "s" && x !== null && y !== null && typeof r.p === "string" && r.p.length <= 200_000) {
      out.push({ t: "s", id, x, y, p: r.p, c, w: num(r.w, 0.1, 60) ?? 4, ...(r.pen ? { pen: 1 as const } : {}) });
    } else if (r.t === "b" && x !== null && y !== null && ["rect", "oval", "diamond", "triangle"].includes(r.k as string)) {
      const w = num(r.w, 1);
      const h = num(r.h, 1);
      if (w === null || h === null) continue;
      out.push({ t: "b", id, k: r.k as ShapeKind, x, y, w, h, c, s: num(r.s, 0.1, 60) ?? 2, ...(typeof r.text === "string" && r.text ? { text: r.text.slice(0, 2000) } : {}) });
    } else if (r.t === "l") {
      const [x1, y1, x2, y2] = [num(r.x1), num(r.y1), num(r.x2), num(r.y2)];
      if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
      out.push({ t: "l", id, x1, y1, x2, y2, c, s: num(r.s, 0.1, 60) ?? 2, ...(r.head ? { head: 1 as const } : {}), ...(okId(r.from) ? { from: r.from } : {}), ...(okId(r.to) ? { to: r.to } : {}) });
    } else if (r.t === "t" && x !== null && y !== null && typeof r.text === "string" && r.text.trim()) {
      out.push({ t: "t", id, x, y, text: r.text.slice(0, 2000), c, size: num(r.size, 4, 200) ?? TEXT_SIZE });
    }
  }
  return out;
}

/** The words on a drawing, so that search can find it. */
export function wordsIn(items: InkItem[]): string {
  return items
    .flatMap((i) => ((i.t === "b" || i.t === "t") && i.text?.trim() ? [i.text.replace(/\s+/g, " ").trim()] : []))
    .join(" · ")
    .slice(0, 4000);
}

// ───────────────────────── small pictures for lists ─────────────────────────

export const THUMB_W = 120;
export const THUMB_H = 90;
const THUMB_MAX_CHARS = 2400;

/** A tiny line drawing (one SVG path, whole numbers) that stands in for the full one in lists. */
export function makeThumb(items: InkItem[], box: Box): string {
  if (!items.length || !box.w || !box.h) return "";
  const scale = Math.min(THUMB_W / box.w, THUMB_H / box.h, 1);
  const ox = (THUMB_W - box.w * scale) / 2;
  const oy = (THUMB_H - box.h * scale) / 2;
  const at = ([x, y]: XY): XY => [(x - box.x) * scale + ox, (y - box.y) * scale + oy];

  const lines: XY[][] = [];
  for (const it of items) {
    if (it.t === "s") lines.push(unpackPoints(it).map(([x, y]) => at([x + it.x, y + it.y])));
    else if (it.t === "l") {
      lines.push([at([it.x1, it.y1]), at([it.x2, it.y2])]);
      if (it.head) lines.push(headPoints(it).map(at));
    } else if (it.t === "b") {
      const o = outlinePoints(it, 28);
      lines.push([...o, o[0]!].map(at));
      if (it.text?.trim()) lines.push([at([it.x + it.w * 0.3, it.y + it.h / 2]), at([it.x + it.w * 0.7, it.y + it.h / 2])]);
    } else {
      const b = textBox(it);
      lines.push([at([b.x, b.y + b.h / 2]), at([b.x + b.w, b.y + b.h / 2])]);
    }
  }

  for (let eps = 0.6; ; eps *= 1.7) {
    let d = "";
    for (const pts of lines) {
      const simple = simplify(pts, eps);
      let [px, py] = simple[0]!.map(Math.round) as XY;
      let part = `M${px} ${py}l`;
      let moved = false;
      for (const p of simple.slice(1)) {
        const [x, y] = p.map(Math.round) as XY;
        if (x === px && y === py) continue;
        part += `${moved ? " " : ""}${x - px} ${y - py}`;
        [px, py] = [x, y];
        moved = true;
      }
      if (moved) d += part;
      else if (pts.length && eps < 1) d += `M${px} ${py}l0 1`;
    }
    if (d.length <= THUMB_MAX_CHARS) return d;
    if (eps > 12) return d.slice(0, d.lastIndexOf("M", THUMB_MAX_CHARS)); // an enormous drawing: show part of it
  }
}

// ───────────────────────── a drawing as an SVG file ─────────────────────────

/** Colours for files that leave the app (they can't use the app's themes). */
export const PRINT_COLORS = ["#2a2520", "#2b5f9e", "#b3402f", "#3d7a4a", "#b97a12", "#7a4a9e"] as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toSvg(items: InkItem[], colors: readonly string[] = PRINT_COLORS): string {
  const b = itemsBox(items);
  const body = items
    .flatMap(paintSteps)
    .map((p) => {
      const c = colors[p.c] ?? colors[0]!;
      if (p.kind === "fill") return `<path d="${p.d}" transform="translate(${p.dx} ${p.dy})" fill="${c}"/>`;
      if (p.kind === "line") return `<path d="${p.d}" fill="none" stroke="${c}" stroke-width="${p.w}" stroke-linecap="round" stroke-linejoin="round"/>`;
      return `<text x="${round(p.x)}" y="${round(p.y)}" font-size="${p.size}" font-family="Georgia, serif" fill="${c}"${p.middle ? ' text-anchor="middle"' : ""}>${esc(p.text)}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" width="${b.w}" height="${b.h}">${body}</svg>`;
}
