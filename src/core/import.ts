/**
 * Block characters read back into a picture, so existing art can be edited:
 * every glyph fills the sub-pixels it covers with one colour. ANSI colour
 * escapes are skipped (colours are not read back), anything that is not a
 * block character or a space becomes empty, and `unknown` lists those.
 */

import { UNITS, glyphOf, maskOf } from "./blocks";
import { type Color, type Division, type Doc, MAX_SIDE, createDoc, width } from "./doc";

export function fromText(text: string, color: Color, sx: Division, sy: Division): { doc: Doc; unknown: string[] } {
  const unknown = new Set<string>();
  const lines = text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => [...line].slice(0, MAX_SIDE))
    .slice(0, MAX_SIDE);
  const cols = Math.max(1, ...lines.map((chars) => chars.length));
  const doc = createDoc(cols, Math.max(1, lines.length), sx, sy);
  const pixels = doc.pixels as (Color | null)[];
  const w = width(doc);
  lines.forEach((chars, row) =>
    chars.forEach((char, col) => {
      const glyph = glyphOf(char);
      if (!glyph) {
        if (char !== " ") unknown.add(char);
        return;
      }
      const mask = maskOf(glyph);
      for (let y = 0; y < sy; y++) {
        for (let x = 0; x < sx; x++) {
          // The unit under this sub-pixel's centre.
          const unitX = Math.floor(((x + 0.5) / sx) * UNITS);
          const unitY = Math.floor(((y + 0.5) / sy) * UNITS);
          if (mask[unitY * UNITS + unitX]) pixels[(row * sy + y) * w + col * sx + x] = color;
        }
      }
    }),
  );
  return { doc, unknown: [...unknown] };
}
