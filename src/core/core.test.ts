import { describe, expect, it } from "vitest";
import { GLYPHS, bestGlyph, glyphOf, maskOf } from "./blocks";
import { createDoc, fill, getPixel, isDoc, line, paintLine, resize, setPixel, subdivide } from "./doc";
import { fromText } from "./import";
import { DEFAULT_PLACEMENT, placeImage } from "./image";
import { render, toAnsi, toHtml, toSvg, toText } from "./output";

const RED = "#ff0000";
const BLUE = "#0000ff";

describe("glyph table", () => {
  it("has no two glyphs of one shape", () => {
    const shapes = GLYPHS.map((g) => maskOf(g).map((on) => (on ? 1 : 0)).join(""));
    expect(new Set(shapes).size).toBe(GLYPHS.length);
  });

  it("covers the right area for each glyph", () => {
    const area = (char: string) => maskOf(glyphOf(char)!).filter(Boolean).length;
    expect(area("█")).toBe(64);
    expect(area("▄")).toBe(32);
    expect(area("▅")).toBe(40);
    expect(area("\u{1FB85}")).toBe(48);
    expect(area("▟")).toBe(48);
    expect(area(" ")).toBe(0);
  });

  it("marks only the Legacy Computing glyphs as extended", () => {
    expect(GLYPHS.filter((g) => g.extended).map((g) => g.char.codePointAt(0)!.toString(16))).toEqual(
      ["1fb82", "1fb87", "1fb83", "1fb88", "1fb84", "1fb89", "1fb85", "1fb8a", "1fb86", "1fb8b"],
    );
  });

  it("finds the exact glyph, or the nearest without extended ones", () => {
    const top = maskOf(glyphOf("\u{1FB85}")!);
    expect(bestGlyph(top, true)).toMatchObject({ distance: 0, glyph: { char: "\u{1FB85}" } });
    const without = bestGlyph(top, false);
    expect(without.glyph.extended).toBe(false);
    expect(without.distance).toBe(16); // ▀ and █ are both two rows off
  });
});

describe("doc", () => {
  it("sets and reads a pixel, and ignores one outside", () => {
    const doc = setPixel(createDoc(2, 2, 2, 4), 1, 3, RED);
    expect(getPixel(doc, 1, 3)).toBe(RED);
    expect(setPixel(doc, 99, 0, RED)).toBe(doc);
  });

  it("draws a line with both ends", () => {
    expect(line(0, 0, 3, 1)).toEqual([[0, 0], [1, 0], [2, 1], [3, 1]]);
    expect(line(2, 2, 2, 2)).toEqual([[2, 2]]);
  });

  it("paints a line and fills a region", () => {
    const doc = paintLine(createDoc(1, 1, 4, 4), [0, 0], [3, 0], RED);
    expect([0, 1, 2, 3].map((x) => getPixel(doc, x, 0))).toEqual([RED, RED, RED, RED]);
    const filled = fill(createDoc(1, 1, 2, 2), 0, 0, BLUE);
    expect(filled.pixels.every((p) => p === BLUE)).toBe(true);
    const walled = fill(setPixel(setPixel(createDoc(1, 1, 4, 1), 1, 0, RED), 2, 0, RED), 0, 0, BLUE);
    expect(walled.pixels).toEqual([BLUE, RED, RED, null]);
  });

  it("resizes keeping the picture at the top left", () => {
    const doc = resize(setPixel(createDoc(2, 1, 1, 1), 0, 0, RED), 1, 2);
    expect(doc.pixels).toEqual([RED, null]);
  });

  it("subdivides finer without changing the picture, and back", () => {
    const doc = setPixel(createDoc(1, 1, 2, 2), 1, 0, RED);
    const fine = subdivide(doc, 8, 8);
    expect(getPixel(fine, 7, 0)).toBe(RED);
    expect(getPixel(fine, 3, 0)).toBeNull();
    expect(subdivide(fine, 2, 2).pixels).toEqual(doc.pixels);
  });

  it("recognises a stored doc and refuses a broken one", () => {
    expect(isDoc(JSON.parse(JSON.stringify(createDoc(3, 2))))).toBe(true);
    expect(isDoc({ ...createDoc(3, 2), pixels: [] })).toBe(false);
    expect(isDoc({ ...createDoc(3, 2), sx: 3 })).toBe(false);
    expect(isDoc(null)).toBe(false);
  });
});

describe("output", () => {
  const cat = `
 ▟▙   ▟▙
▐█🮅███🮅█▌
██▅▛█▜▅██
▝███▆███▘`.slice(1);

  it("reads text back and draws the same text", () => {
    const { doc, unknown } = fromText(cat, RED, 2, 8);
    expect(unknown).toEqual([]);
    const rendered = render(doc, { extended: true });
    expect(rendered.approximated).toBe(0);
    expect(toText(rendered)).toBe(cat);
  });

  it("leaves out extended glyphs when asked", () => {
    const { doc } = fromText("\u{1FB85}", RED, 2, 8);
    const rendered = render(doc, { extended: false });
    expect(rendered.approximated).toBe(1);
    expect(glyphOf(rendered.cells[0][0].char)!.extended).toBe(false);
  });

  it("reports characters it cannot read", () => {
    expect(fromText("a▀\u001b[31m▀", RED, 2, 2).unknown).toEqual(["a"]);
  });

  it("draws a two-tone cell as a glyph over a background", () => {
    let doc = createDoc(1, 1, 2, 2);
    for (const [x, y, c] of [[0, 0, RED], [1, 0, RED], [0, 1, BLUE], [1, 1, BLUE]] as const) doc = setPixel(doc, x, y, c);
    const rendered = render(doc, { extended: true });
    expect(rendered.approximated).toBe(0);
    expect(rendered.cells[0][0]).toMatchObject({ char: "▀", fg: expect.stringMatching(/^#/), bg: expect.stringMatching(/^#/) });
    expect(rendered.cells[0][0].fg).not.toBe(rendered.cells[0][0].bg);
  });

  it("counts a cell of three colours as approximated", () => {
    let doc = createDoc(1, 1, 2, 2);
    doc = setPixel(setPixel(setPixel(doc, 0, 0, RED), 1, 0, BLUE), 0, 1, "#00ff00");
    expect(render(doc, { extended: true }).approximated).toBe(1);
  });

  it("writes ANSI with colour escapes and trims empty ends", () => {
    const { doc } = fromText(" █ ", RED, 2, 8);
    const ansi = toAnsi(render(doc, { extended: true }));
    expect(ansi).toBe("\u001b[0m".concat(" ").replace(/^\u001b\[0m/, "") + "\u001b[0m\u001b[38;2;255;0;0m█\u001b[0m");
  });

  it("writes HTML with one span per colour run, escaped", () => {
    const { doc } = fromText("██", RED, 1, 1);
    expect(toHtml(render(doc, { extended: true }))).toBe('<span style="color:#ff0000">██</span>');
  });

  it("writes SVG with one path per colour and merged runs", () => {
    let doc = createDoc(1, 1, 4, 1);
    doc = paintLine(doc, [0, 0], [2, 0], RED);
    const svg = toSvg(doc, { background: null });
    expect(svg).toContain('<path fill="#ff0000" d="M0 0h3v1h-3z"/>');
    expect(svg).toContain('viewBox="0 0 4 1"');
    expect(svg).toContain('width="0.6em" height="1.32em"');
    expect(svg).not.toContain("<rect");
    expect(toSvg(doc, { background: "#000000" })).toContain('<rect width="4" height="1" fill="#000000"/>');
  });
});

describe("image placement", () => {
  const picture = { w: 4, h: 2 };
  const image = { w: 100, h: 100 };

  it("contains, covers and stretches around the centre", () => {
    expect(placeImage(image, picture, DEFAULT_PLACEMENT)).toEqual({ x: 1, y: 0, w: 2, h: 2 });
    expect(placeImage(image, picture, { ...DEFAULT_PLACEMENT, mode: "cover" })).toEqual({ x: 0, y: -1, w: 4, h: 4 });
    expect(placeImage(image, picture, { ...DEFAULT_PLACEMENT, mode: "stretch" })).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  });

  it("scales about its centre and shifts by a fraction of the picture", () => {
    expect(placeImage(image, picture, { mode: "contain", scale: 2, x: 0, y: 0 })).toEqual({ x: 0, y: -1, w: 4, h: 4 });
    expect(placeImage(image, picture, { mode: "stretch", scale: 1, x: 0.25, y: -0.5 })).toEqual({ x: 1, y: -1, w: 4, h: 2 });
  });
});

describe("svg with an image", () => {
  it("places the image in sections, which are narrower and shorter than the em box", () => {
    const doc = createDoc(1, 1, 2, 4); // a section is 0.3em × 0.33em
    const svg = toSvg(doc, { background: null, image: { href: "data:x", opacity: 0.5, box: { x: 0.3, y: 0.33, w: 0.6, h: 0.66 } } });
    expect(svg).toContain('<image href="data:x" x="1" y="1" width="2" height="2" preserveAspectRatio="none" opacity="0.5"/>');
  });
});
