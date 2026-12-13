/**
 * The picture: a grid of `cols` × `rows` characters, each cut into `sx` × `sy`
 * sub-pixels that hold a colour or nothing. `sx` and `sy` are 1, 2, 4 or 8, so
 * a sub-pixel is a whole number of the 8×8 units a glyph is described in.
 * Pixels are immutable by convention: every edit returns a new `Doc`, which is
 * what makes undo a stack of references.
 */

import { UNITS } from "./blocks";

export type Color = string; // "#rrggbb"

export const DIVISIONS = [1, 2, 4, 8] as const;
export type Division = (typeof DIVISIONS)[number];

export interface Doc {
  cols: number;
  rows: number;
  sx: Division;
  sy: Division;
  /** Row-major, `cols * sx` wide and `rows * sy` tall. */
  pixels: readonly (Color | null)[];
}

export const MAX_SIDE = 80;

export const width = (doc: Doc) => doc.cols * doc.sx;
export const height = (doc: Doc) => doc.rows * doc.sy;

export function createDoc(cols: number, rows: number, sx: Division = 2, sy: Division = 8): Doc {
  return { cols, rows, sx, sy, pixels: new Array<Color | null>(cols * sx * rows * sy).fill(null) };
}

export function inside(doc: Doc, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < width(doc) && y < height(doc);
}

export function getPixel(doc: Doc, x: number, y: number): Color | null {
  return inside(doc, x, y) ? doc.pixels[y * width(doc) + x] : null;
}

/** A copy with one pixel set; the same doc when it is outside or already that. */
export function setPixel(doc: Doc, x: number, y: number, color: Color | null): Doc {
  if (!inside(doc, x, y) || getPixel(doc, x, y) === color) return doc;
  const pixels = doc.pixels.slice();
  pixels[y * width(doc) + x] = color;
  return { ...doc, pixels };
}

/** Every pixel on the straight line between two, ends included (Bresenham). */
export function line(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const points: [number, number][] = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const stepX = x0 < x1 ? 1 : -1;
  const stepY = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (let x = x0, y = y0; ; ) {
    points.push([x, y]);
    if (x === x1 && y === y1) return points;
    const doubled = 2 * error;
    if (doubled >= dy) {
      error += dy;
      x += stepX;
    }
    if (doubled <= dx) {
      error += dx;
      y += stepY;
    }
  }
}

/** Paints every pixel of a line, a brush of one sub-pixel. */
export function paintLine(doc: Doc, from: [number, number], to: [number, number], color: Color | null): Doc {
  const pixels = doc.pixels.slice();
  const w = width(doc);
  let changed = false;
  for (const [x, y] of line(from[0], from[1], to[0], to[1])) {
    if (!inside(doc, x, y) || pixels[y * w + x] === color) continue;
    pixels[y * w + x] = color;
    changed = true;
  }
  return changed ? { ...doc, pixels } : doc;
}

/** Replaces the area of one colour (or of nothing) around a pixel, as a paint bucket does. */
export function fill(doc: Doc, x: number, y: number, color: Color | null): Doc {
  if (!inside(doc, x, y)) return doc;
  const target = getPixel(doc, x, y);
  if (target === color) return doc;
  const w = width(doc);
  const pixels = doc.pixels.slice();
  const stack = [y * w + x];
  while (stack.length) {
    const at = stack.pop()!;
    if (pixels[at] !== target) continue;
    pixels[at] = color;
    const px = at % w;
    if (px > 0) stack.push(at - 1);
    if (px < w - 1) stack.push(at + 1);
    if (at >= w) stack.push(at - w);
    if (at + w < pixels.length) stack.push(at + w);
  }
  return { ...doc, pixels };
}

/** The same picture on a grid of another size, anchored top-left; new area is empty. */
export function resize(doc: Doc, cols: number, rows: number): Doc {
  const next = createDoc(cols, rows, doc.sx, doc.sy);
  const pixels = next.pixels as (Color | null)[];
  const w = width(next);
  for (let y = 0; y < Math.min(height(doc), height(next)); y++) {
    for (let x = 0; x < Math.min(width(doc), w); x++) pixels[y * w + x] = getPixel(doc, x, y);
  }
  return next;
}

/**
 * The same picture cut into other sub-pixels. A new sub-pixel takes the colour
 * at its own centre, so cutting finer keeps the picture exactly and coarser
 * keeps what covers the middle of each new piece.
 */
export function subdivide(doc: Doc, sx: Division, sy: Division): Doc {
  const next = createDoc(doc.cols, doc.rows, sx, sy);
  const pixels = next.pixels as (Color | null)[];
  const w = width(next);
  for (let y = 0; y < height(next); y++) {
    for (let x = 0; x < w; x++) {
      // Where this sub-pixel's centre falls among the old ones of the same character.
      const oldX = Math.floor(x / sx) * doc.sx + Math.floor((((x % sx) + 0.5) / sx) * doc.sx);
      const oldY = Math.floor(y / sy) * doc.sy + Math.floor((((y % sy) + 0.5) / sy) * doc.sy);
      pixels[y * w + x] = getPixel(doc, oldX, oldY);
    }
  }
  return next;
}

/** The colour of each of the 64 units of one cell, row by row. */
export function cellUnits(doc: Doc, col: number, row: number): (Color | null)[] {
  const w = width(doc);
  const units: (Color | null)[] = [];
  for (let uy = 0; uy < UNITS; uy++) {
    const y = row * doc.sy + Math.floor((uy * doc.sy) / UNITS);
    for (let ux = 0; ux < UNITS; ux++) {
      const x = col * doc.sx + Math.floor((ux * doc.sx) / UNITS);
      units.push(doc.pixels[y * w + x]);
    }
  }
  return units;
}

/** Whether a doc is the shape this module makes, for what comes back out of storage. */
export function isDoc(value: unknown): value is Doc {
  if (typeof value !== "object" || value === null) return false;
  const doc = value as Partial<Doc>;
  const ok = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max;
  if (!ok(doc.cols, MAX_SIDE) || !ok(doc.rows, MAX_SIDE)) return false;
  if (!DIVISIONS.includes(doc.sx as Division) || !DIVISIONS.includes(doc.sy as Division)) return false;
  return (
    Array.isArray(doc.pixels) &&
    doc.pixels.length === doc.cols * doc.sx! * doc.rows * doc.sy! &&
    doc.pixels.every((p) => p === null || (typeof p === "string" && /^#[0-9a-f]{6}$/i.test(p)))
  );
}
