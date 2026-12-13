# subascii

Draw pictures in block characters at finer than character resolution, then
export them as an SVG or as text.

- **Sections inside a character.** Each character is cut into 1, 2, 4 or 8
  sections across and down (default 2 across, 8 down, which is enough to draw
  every Unicode block element: eighths, halves and quadrants). Click or drag
  to paint a section, right button to erase.
- **Colour.** A palette and a colour picker; every section has its own colour.
- **Output.**
  - **SVG:** the picture exactly as drawn, sized in `em` at a terminal cell's
    proportions (0.6 × 1.32), so it sits in a line of text.
  - **Text:** block characters, no colour.
  - **ANSI:** block characters with 24-bit colour escapes.
  - **HTML:** the same as spans with inline colours.
- **Import.** Paste block characters to edit existing art.

A terminal cell holds one glyph in one foreground and one background colour,
and only some shapes exist as characters. A character the picture draws in a
way no glyph can is drawn as nearly as possible and counted in the note under
the output tabs. A cell of two colours that fills it is exact: one colour as
the glyph, the other as the background. The `1FB82–1FB8B` eighths are in
Symbols for Legacy Computing, which few fonts have (kitty draws them itself),
so they can be turned off.

Tools: P pen, E eraser, F fill, I pick a colour, Ctrl+Z undo, Ctrl+Shift+Z or
Ctrl+Y redo. The picture and settings are saved in the browser's
`localStorage`.

## Development

```bash
npm install
npm run dev      # Vite dev server
npm test         # Vitest, for src/core
npm run build    # type-check and build to dist/
```

`src/core` is the whole model and has no DOM: `blocks.ts` (every glyph as
rectangles on an 8×8 grid, and the nearest glyph to a shape), `doc.ts` (the
picture and its edits), `output.ts` and `import.ts`. `src/main.ts` is the
interface. Dependencies are pinned to exact versions (`.npmrc`).

## Development

```sh
npm ci
npm run dev    # local server
npm test       # unit tests
npm run build  # type check and build into dist/
```

Every push to `main` builds the site and publishes it to GitHub Pages at
<https://subascii.tomweise.dev>.
