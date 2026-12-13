/**
 * What the picture comes out as: an SVG, or text in block characters, plain, with
 * ANSI colours, or as HTML. A terminal cell holds one glyph in one foreground
 * and one background colour, so a character of a picture with more colours
 * than that is drawn as well as it can be and counted in `approximated`.
 */

import { bestGlyph } from "./blocks";
import { type Color, type Doc, cellUnits, getPixel, height, width } from "./doc";
import { type Box } from "./image";

export interface Cell {
  char: string;
  fg: Color | null;
  bg: Color | null;
}

export interface Rendered {
  cells: Cell[][];
  /** Characters whose picture no glyph and colour pair draws exactly. */
  approximated: number;
}

export interface TextOptions {
  /** Allow the Legacy Computing eighths (1FB82–1FB8B), which few fonts have. */
  extended: boolean;
}

/** Terminal cells are 0.6em wide and about 1.32em tall in JetBrains Mono. */
export const CELL_EM = { width: 0.6, height: 1.32 } as const;

/** One character's glyph and colours. */
function renderCell(units: (Color | null)[], extended: boolean): { cell: Cell; exact: boolean } {
  const counts = new Map<Color, number>();
  for (const color of units) if (color) counts.set(color, (counts.get(color) ?? 0) + 1);
  if (counts.size === 0) return { cell: { char: " ", fg: null, bg: null }, exact: true };

  const ranked = [...counts].sort((a, b) => b[1] - a[1]).map(([color]) => color);
  const [fg, other] = ranked;
  // Two colours that fill the cell are a glyph in one over a background of the other.
  const twoTone = ranked.length === 2 && units.every((color) => color !== null);
  const { glyph, distance } = bestGlyph(
    units.map((color) => color === fg),
    extended,
  );
  return {
    cell: { char: glyph.char, fg, bg: twoTone ? other : null },
    exact: distance === 0 && (ranked.length === 1 || twoTone),
  };
}

export function render(doc: Doc, { extended }: TextOptions): Rendered {
  let approximated = 0;
  const cells: Cell[][] = [];
  for (let row = 0; row < doc.rows; row++) {
    const line: Cell[] = [];
    for (let col = 0; col < doc.cols; col++) {
      const { cell, exact } = renderCell(cellUnits(doc, col, row), extended);
      if (!exact) approximated++;
      line.push(cell);
    }
    cells.push(line);
  }
  return { cells, approximated };
}

/** A row without its trailing empty cells, which only add width. */
function trimmed(line: Cell[]): Cell[] {
  let end = line.length;
  while (end > 0 && line[end - 1].char === " " && !line[end - 1].bg) end--;
  return line.slice(0, end);
}

/** Block characters only, colours dropped. */
export function toText(rendered: Rendered): string {
  return rendered.cells.map((line) => trimmed(line).map((cell) => cell.char).join("")).join("\n");
}

const rgb = (color: Color) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

/** Block characters with 24-bit colour escapes, reset at the end of every line. */
export function toAnsi(rendered: Rendered): string {
  return rendered.cells
    .map((line) => {
      let out = "";
      let fg: Color | null = null;
      let bg: Color | null = null;
      for (const cell of trimmed(line)) {
        if (cell.fg !== fg || cell.bg !== bg) {
          out += "\u001b[0m";
          if (cell.fg) out += `\u001b[38;2;${rgb(cell.fg).join(";")}m`;
          if (cell.bg) out += `\u001b[48;2;${rgb(cell.bg).join(";")}m`;
          fg = cell.fg;
          bg = cell.bg;
        }
        out += cell.char;
      }
      return fg || bg ? `${out}\u001b[0m` : out.replace(/^\u001b\[0m/, "");
    })
    .join("\n");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** The text as spans with inline colours, for a `<pre>`. Runs of one style share a span. */
export function toHtml(rendered: Rendered): string {
  return rendered.cells
    .map((line) => {
      let out = "";
      let run = "";
      let style = "";
      const flush = () => {
        if (run) out += style ? `<span style="${style}">${escapeHtml(run)}</span>` : escapeHtml(run);
        run = "";
      };
      for (const cell of trimmed(line)) {
        const next = [cell.fg && `color:${cell.fg}`, cell.bg && `background:${cell.bg}`].filter(Boolean).join(";");
        if (next !== style) {
          flush();
          style = next;
        }
        run += cell.char;
      }
      flush();
      return out;
    })
    .join("\n");
}

export interface SvgOptions {
  /** Painted behind the picture; none leaves it transparent. */
  background: Color | null;
  /** An image behind the picture, `box` in em as `placeImage` gives it for the whole picture. */
  image?: { href: string; opacity: number; box: Box } | null;
}

/**
 * The picture itself, exactly as drawn: one path per colour, a rectangle for
 * each horizontal run of sub-pixels. Sized in em at the terminal's cell
 * proportions, so it sits in a line of text as the characters would.
 */
export function toSvg(doc: Doc, { background, image }: SvgOptions): string {
  const w = width(doc);
  const h = height(doc);
  const paths = new Map<Color, string>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; ) {
      const color = getPixel(doc, x, y);
      if (!color) {
        x++;
        continue;
      }
      let end = x + 1;
      while (getPixel(doc, end, y) === color) end++;
      paths.set(color, `${paths.get(color) ?? ""}M${x} ${y}h${end - x}v1h${x - end}z`);
      x = end;
    }
  }
  const em = (n: number) => +n.toFixed(3);
  const body = [
    background ? `<rect width="${w}" height="${h}" fill="${background}"/>` : "",
    // Sections are not square, so the box in em is divided by a section's size in em.
    image
      ? `<image href="${image.href}" x="${em(image.box.x / (CELL_EM.width / doc.sx))}" y="${em(image.box.y / (CELL_EM.height / doc.sy))}" width="${em(image.box.w / (CELL_EM.width / doc.sx))}" height="${em(image.box.h / (CELL_EM.height / doc.sy))}" preserveAspectRatio="none" opacity="${em(image.opacity)}"/>`
      : "",
    ...[...paths].map(([color, d]) => `<path fill="${color}" d="${d}"/>`),
  ].filter(Boolean);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" shape-rendering="crispEdges"`,
    `     width="${em(doc.cols * CELL_EM.width)}em" height="${em(doc.rows * CELL_EM.height)}em">`,
    ...body.map((row) => `  ${row}`),
    `</svg>`,
  ].join("\n");
}
