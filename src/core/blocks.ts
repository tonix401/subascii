/**
 * The block characters, as shapes. Each is a union of rectangles on an 8×8
 * grid covering one character cell, so a cell of any picture can be compared
 * with every glyph that could draw it. Eighths are the finest the Unicode
 * block elements go (▁…█ and ▏…▉), and the quadrants (▘▝▖▗ and their unions)
 * are the only shapes that mix both directions.
 *
 * `extended` marks glyphs outside Block Elements (U+2580–259F): the 1FB82–1FB8B
 * eighths from Symbols for Legacy Computing. Few fonts draw them, and kitty
 * draws them itself, so the editor can leave them out.
 */

/** A filled rectangle on the cell's 8×8 grid: x, y, width, height. */
export type Rect = readonly [x: number, y: number, width: number, height: number];

export interface Glyph {
  char: string;
  rects: readonly Rect[];
  extended: boolean;
}

/** Cells are 8 units each way. */
export const UNITS = 8;

const UL: Rect = [0, 0, 4, 4];
const UR: Rect = [4, 0, 4, 4];
const LL: Rect = [0, 4, 4, 4];
const LR: Rect = [4, 4, 4, 4];

const code = (point: number) => String.fromCodePoint(point);

function build(): Glyph[] {
  const glyphs: Glyph[] = [{ char: " ", rects: [], extended: false }];
  const add = (point: number, rect: Rect | readonly Rect[]) => {
    const rects = typeof rect[0] === "number" ? [rect as Rect] : (rect as readonly Rect[]);
    glyphs.push({ char: code(point), rects, extended: point > 0xffff });
  };

  // Lower 1/8 … full: U+2581–2588.
  for (let n = 1; n <= 8; n++) add(0x2580 + n, [0, 8 - n, 8, n]);
  // Left 7/8 … 1/8: U+2589 down to U+258F.
  for (let n = 1; n <= 7; n++) add(0x258f - (n - 1), [0, 0, n, 8]);
  // Upper 1/8 … 7/8 and right 1/8 … 7/8: the halves and 1/8s are in Block
  // Elements, the rest in Legacy Computing.
  const upper = [0x2594, 0x1fb82, 0x1fb83, 0x2580, 0x1fb84, 0x1fb85, 0x1fb86];
  const right = [0x2595, 0x1fb87, 0x1fb88, 0x2590, 0x1fb89, 0x1fb8a, 0x1fb8b];
  for (let n = 1; n <= 7; n++) {
    add(upper[n - 1], [0, 0, 8, n]);
    add(right[n - 1], [8 - n, 0, n, 8]);
  }
  // Quadrants: U+2596–259F.
  add(0x2596, [LL]);
  add(0x2597, [LR]);
  add(0x2598, [UL]);
  add(0x2599, [UL, LL, LR]);
  add(0x259a, [UL, LR]);
  add(0x259b, [UL, UR, LL]);
  add(0x259c, [UL, UR, LR]);
  add(0x259d, [UR]);
  add(0x259e, [UR, LL]);
  add(0x259f, [UR, LL, LR]);
  return glyphs;
}

export const GLYPHS: readonly Glyph[] = build();

const BY_CHAR = new Map(GLYPHS.map((g) => [g.char, g]));

/** The glyph for a character, if it is one the editor knows. */
export function glyphOf(char: string): Glyph | undefined {
  return BY_CHAR.get(char);
}

/** Which of a cell's 64 units a glyph fills, row by row. */
export function maskOf(glyph: Glyph): boolean[] {
  const mask = new Array<boolean>(UNITS * UNITS).fill(false);
  for (const [x, y, width, height] of glyph.rects) {
    for (let row = y; row < y + height; row++) {
      for (let col = x; col < x + width; col++) mask[row * UNITS + col] = true;
    }
  }
  return mask;
}

const MASKS = GLYPHS.map((glyph) => ({ glyph, mask: maskOf(glyph) }));

const key = (mask: readonly boolean[]) => mask.map((on) => (on ? "1" : "0")).join("");
const EXACT = new Map(MASKS.map(({ glyph, mask }) => [key(mask), glyph]));

/**
 * The glyph that draws `mask` best, and how many of the cell's 64 units it
 * gets wrong. Zero when some glyph is exactly that shape; otherwise the
 * nearest, ties going to the earlier glyph in the table.
 */
export function bestGlyph(mask: readonly boolean[], allowExtended: boolean): { glyph: Glyph; distance: number } {
  const exact = EXACT.get(key(mask));
  if (exact && (allowExtended || !exact.extended)) return { glyph: exact, distance: 0 };
  let best = { glyph: GLYPHS[0], distance: Infinity };
  for (const { glyph, mask: shape } of MASKS) {
    if (glyph.extended && !allowExtended) continue;
    let distance = 0;
    for (let i = 0; i < mask.length && distance < best.distance; i++) if (mask[i] !== shape[i]) distance++;
    if (distance < best.distance) best = { glyph, distance };
  }
  return best;
}
