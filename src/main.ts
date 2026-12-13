import "./style.css";
import { DIVISIONS, MAX_SIDE, type Color, type Doc } from "./core/doc";
import { createDoc, fill, getPixel, height, isDoc, paintLine, resize, subdivide, width } from "./core/doc";
import { DEFAULT_PLACEMENT, FIT_MODES, placeImage, type FitMode, type Placement } from "./core/image";
import { fromText } from "./core/import";
import { CELL_EM, render, toAnsi, toHtml, toSvg, toText } from "./core/output";

type Tool = "pen" | "eraser" | "fill" | "pick" | "move";
type Format = "svg" | "text" | "ansi" | "html";

const STORAGE_KEY = "subascii.v1";
const HISTORY_LIMIT = 200;

const CAT = `
 ▟▙   ▟▙
▐█🮅███🮅█▌
██▅▛█▜▅██
▝███▆███▘`.slice(1);

const DEFAULT_PALETTE = [
  "#d97757", "#ffffff", "#9aa0a6", "#000000", "#f7768e", "#e0af68",
  "#9ece6a", "#7dcfff", "#7aa2f7", "#bb9af7", "#7dd6d6", "#2b323a",
];

/** The image behind the picture: the file, and how it sits. */
interface Reference extends Placement {
  src: string;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
}

interface State {
  doc: Doc;
  tool: Tool;
  color: Color;
  palette: Color[];
  background: Color;
  zoom: number;
  grid: boolean;
  extended: boolean;
  svgBackground: boolean;
  svgImage: boolean;
  reference: Reference | null;
  format: Format;
}

function initial(): State {
  const color = DEFAULT_PALETTE[0];
  return {
    doc: fromText(CAT, color, 2, 8).doc,
    tool: "pen",
    color,
    palette: DEFAULT_PALETTE,
    background: "#0b1214",
    zoom: 72,
    grid: true,
    extended: true,
    svgBackground: false,
    svgImage: false,
    reference: null,
    format: "svg",
  };
}

const isColor = (value: unknown): value is Color => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

const finite = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

function readReference(value: unknown): Reference | null {
  if (typeof value !== "object" || value === null) return null;
  const saved = value as Partial<Reference>;
  if (typeof saved.src !== "string" || !saved.src.startsWith("data:image/")) return null;
  return {
    src: saved.src,
    width: finite(saved.width, 1, 1e5, 1),
    height: finite(saved.height, 1, 1e5, 1),
    opacity: finite(saved.opacity, 0, 1, 0.5),
    visible: saved.visible !== false,
    mode: FIT_MODES.includes(saved.mode as FitMode) ? (saved.mode as FitMode) : DEFAULT_PLACEMENT.mode,
    scale: finite(saved.scale, 0.1, 4, 1),
    x: finite(saved.x, -1, 1, 0),
    y: finite(saved.y, -1, 1, 0),
  };
}

function load(): State {
  const state = initial();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return state;
    if (isDoc(saved.doc)) state.doc = saved.doc;
    if (["pen", "eraser", "fill", "pick", "move"].includes(saved.tool)) state.tool = saved.tool;
    if (isColor(saved.color)) state.color = saved.color;
    if (Array.isArray(saved.palette) && saved.palette.every(isColor)) state.palette = saved.palette.slice(0, 24);
    if (isColor(saved.background)) state.background = saved.background;
    if (typeof saved.zoom === "number") state.zoom = Math.min(96, Math.max(16, saved.zoom));
    for (const flag of ["grid", "extended", "svgBackground", "svgImage"] as const) if (typeof saved[flag] === "boolean") state[flag] = saved[flag];
    if (["svg", "text", "ansi", "html"].includes(saved.format)) state.format = saved.format;
    state.reference = readReference(saved.reference);
    if (!state.reference && state.tool === "move") state.tool = "pen";
  } catch {
    // Storage may be blocked or hold something else: start from the default.
  }
  return state;
}

function save(state: State) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // A big image can fill the quota: keep the picture and settings without it.
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, reference: null }));
    } catch {
      // Not persisting is fine.
    }
  }
}

function q<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

const state = load();
let past: Doc[] = [];
let future: Doc[] = [];

const canvas = q<HTMLCanvasElement>("#canvas");
const ctx = canvas.getContext("2d")!;
const statusEl = q("#status");
const outputEl = q<HTMLTextAreaElement>("#output");
const previewEl = q("#preview");
const noteEl = q("#note");

// ── History ────────────────────────────────────────────────────────────────

function commit(doc: Doc) {
  if (doc === state.doc) return;
  past.push(state.doc);
  if (past.length > HISTORY_LIMIT) past.shift();
  future = [];
  state.doc = doc;
  changed();
}

function undo() {
  const previous = past.pop();
  if (!previous) return;
  future.push(state.doc);
  state.doc = previous;
  changed();
}

function redo() {
  const next = future.pop();
  if (!next) return;
  past.push(state.doc);
  state.doc = next;
  changed();
}

// ── Canvas ─────────────────────────────────────────────────────────────────

/** Size of one character on screen, in pixels, at the terminal's proportions. */
function cellSize() {
  return { w: CELL_EM.width * state.zoom, h: CELL_EM.height * state.zoom };
}

let hover: [number, number] | null = null;

/** The picture's size in em, the unit the image's box is in. */
function pictureEm() {
  return { w: state.doc.cols * CELL_EM.width, h: state.doc.rows * CELL_EM.height };
}

function referenceBox(reference: Reference) {
  return placeImage({ w: reference.width, h: reference.height }, pictureEm(), reference);
}

/** The element the canvas draws the image from; its `src` follows the state. */
const referenceImage = new Image();
referenceImage.addEventListener("load", () => draw());
function syncReferenceImage() {
  const src = state.reference?.src ?? "";
  if (src && referenceImage.getAttribute("src") !== src) referenceImage.src = src;
  else if (!src && referenceImage.hasAttribute("src")) referenceImage.removeAttribute("src");
}

function draw() {
  const { doc } = state;
  const cell = cellSize();
  const spw = cell.w / doc.sx;
  const sph = cell.h / doc.sy;
  const cssW = Math.round(cell.w * doc.cols);
  const cssH = Math.round(cell.h * doc.rows);
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  // Only the width: the height follows the canvas's own proportions, so CSS can shrink it to fit.
  canvas.style.width = `${cssW}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = state.background;
  ctx.fillRect(0, 0, cssW, cssH);

  const reference = state.reference;
  if (reference?.visible && referenceImage.complete && referenceImage.naturalWidth) {
    const box = referenceBox(reference);
    ctx.globalAlpha = reference.opacity;
    ctx.drawImage(referenceImage, box.x * state.zoom, box.y * state.zoom, box.w * state.zoom, box.h * state.zoom);
    ctx.globalAlpha = 1;
  }

  const w = width(doc);
  for (let y = 0; y < height(doc); y++) {
    for (let x = 0; x < w; x++) {
      const color = doc.pixels[y * w + x];
      if (!color) continue;
      ctx.fillStyle = color;
      // Edges are rounded, not sizes, so neighbours meet without a seam.
      const x0 = Math.round(x * spw);
      const y0 = Math.round(y * sph);
      ctx.fillRect(x0, y0, Math.round((x + 1) * spw) - x0, Math.round((y + 1) * sph) - y0);
    }
  }

  if (state.grid) {
    ctx.lineWidth = 1;
    const line = (x0: number, y0: number, x1: number, y1: number) => {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    if (spw >= 4 && sph >= 4) {
      ctx.strokeStyle = "rgba(128,128,128,0.18)";
      for (let x = 1; x < w; x++) if (x % doc.sx) line(Math.round(x * spw) + 0.5, 0, Math.round(x * spw) + 0.5, cssH);
      for (let y = 1; y < height(doc); y++) if (y % doc.sy) line(0, Math.round(y * sph) + 0.5, cssW, Math.round(y * sph) + 0.5);
    }
    ctx.strokeStyle = "rgba(128,128,128,0.5)";
    for (let col = 1; col < doc.cols; col++) line(Math.round(col * cell.w) + 0.5, 0, Math.round(col * cell.w) + 0.5, cssH);
    for (let row = 1; row < doc.rows; row++) line(0, Math.round(row * cell.h) + 0.5, cssW, Math.round(row * cell.h) + 0.5);
  }

  if (hover) {
    ctx.strokeStyle = state.tool === "eraser" ? "#f7768e" : "#ffffff";
    ctx.strokeRect(Math.round(hover[0] * spw) + 0.5, Math.round(hover[1] * sph) + 0.5, Math.max(1, Math.round(spw) - 1), Math.max(1, Math.round(sph) - 1));
  }
}

/** The sub-pixel under a pointer event, clamped to the picture. */
function pixelAt(event: PointerEvent): [number, number] {
  // Measured on the element as shown, which CSS may have shrunk below the zoom's size.
  const rect = canvas.getBoundingClientRect();
  const { doc } = state;
  const x = Math.floor(((event.clientX - rect.left) / rect.width) * width(doc));
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * height(doc));
  return [Math.min(width(doc) - 1, Math.max(0, x)), Math.min(height(doc) - 1, Math.max(0, y))];
}

let stroke: { last: [number, number]; color: Color | null; start: Doc } | null = null;
/** The image being dragged: where the pointer and the image were when it started. */
let drag: { startX: number; startY: number; x: number; y: number } | null = null;

canvas.addEventListener("contextmenu", (event) => event.preventDefault());

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 && event.button !== 2) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  const at = pixelAt(event);
  const erase = event.button === 2 || state.tool === "eraser";
  const color = erase ? null : state.color;

  if (state.tool === "move" && state.reference) {
    drag = { startX: event.clientX, startY: event.clientY, x: state.reference.x, y: state.reference.y };
    return;
  }
  if (state.tool === "pick") {
    const picked = getPixel(state.doc, at[0], at[1]);
    if (picked) setColor(picked);
    return;
  }
  if (state.tool === "fill") {
    commit(fill(state.doc, at[0], at[1], color));
    return;
  }
  stroke = { last: at, color, start: state.doc };
  state.doc = paintLine(state.doc, at, at, color);
  draw();
});

canvas.addEventListener("pointermove", (event) => {
  if (drag && state.reference) {
    const rect = canvas.getBoundingClientRect();
    state.reference.x = finite(drag.x + (event.clientX - drag.startX) / rect.width, -1, 1, 0);
    state.reference.y = finite(drag.y + (event.clientY - drag.startY) / rect.height, -1, 1, 0);
    changed();
    draw();
    return;
  }
  const at = pixelAt(event);
  hover = at;
  showStatus(at);
  if (stroke) {
    state.doc = paintLine(state.doc, stroke.last, at, stroke.color);
    stroke.last = at;
  }
  draw();
});

canvas.addEventListener("pointerleave", () => {
  hover = null;
  showStatus(null);
  draw();
});

function endStroke() {
  drag = null;
  if (!stroke) return;
  const { start } = stroke;
  stroke = null;
  // The stroke edited the doc as it went; it is one step in the history.
  const result = state.doc;
  state.doc = start;
  commit(result);
}
canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);

// Scrolling over the canvas with the image tool scales the image.
canvas.addEventListener(
  "wheel",
  (event) => {
    if (state.tool !== "move" || !state.reference) return;
    event.preventDefault();
    state.reference.scale = finite(state.reference.scale * Math.exp(-event.deltaY * 0.001), 0.1, 4, 1);
    changed();
    draw();
  },
  { passive: false },
);

const statusColor = q("#statusColor");

/** Where the pointer is: character column and row, the section in it, and its colour. */
function showStatus(at: [number, number] | null) {
  statusColor.hidden = !at;
  if (!at) {
    statusEl.textContent = "";
    return;
  }
  const [x, y] = at;
  const { doc } = state;
  const color = getPixel(doc, x, y);
  statusColor.classList.toggle("empty", !color);
  statusColor.style.background = color ?? "";
  statusEl.textContent = `char ${Math.floor(x / doc.sx) + 1},${Math.floor(y / doc.sy) + 1}  section ${(x % doc.sx) + 1},${(y % doc.sy) + 1}`;
}

// ── Controls ───────────────────────────────────────────────────────────────

const colorInput = q<HTMLInputElement>("#color");
const swatchesEl = q("#swatches");

function setColor(color: Color) {
  state.color = color.toLowerCase();
  if (state.tool === "eraser" || state.tool === "pick") state.tool = "pen";
  changed();
}

colorInput.addEventListener("input", () => setColor(colorInput.value));

function renderSwatches() {
  // The last tile adds the current colour; it is disabled when the palette has it.
  const add = document.createElement("button");
  add.className = "swatch add";
  add.title = "Add the colour to the palette";
  add.setAttribute("aria-label", add.title);
  add.innerHTML = `<svg class="icon"><use href="#i-plus" /></svg>`;
  add.disabled = state.palette.includes(state.color);
  add.addEventListener("click", () => {
    state.palette = [...state.palette, state.color].slice(-24);
    changed();
  });
  swatchesEl.replaceChildren(
    ...state.palette.map((color) => {
      const swatch = document.createElement("button");
      swatch.className = "swatch";
      swatch.style.background = color;
      swatch.title = color;
      swatch.setAttribute("role", "option");
      swatch.setAttribute("aria-selected", String(color === state.color));
      swatch.addEventListener("click", () => setColor(color));
      return swatch;
    }),
    add,
  );
}

document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((button) =>
  button.addEventListener("click", () => {
    state.tool = button.dataset.tool as Tool;
    changed();
  }),
);

q("#undo").addEventListener("click", undo);
q("#redo").addEventListener("click", redo);
q("#clear").addEventListener("click", () => commit(createDoc(state.doc.cols, state.doc.rows, state.doc.sx, state.doc.sy)));

const colsInput = q<HTMLInputElement>("#cols");
const rowsInput = q<HTMLInputElement>("#rows");
/** A segmented control of the divisions; picking one subdivides the picture along its axis. */
function divisionButtons(selector: string, axis: "sx" | "sy") {
  const group = q(selector);
  for (const n of DIVISIONS) {
    const button = document.createElement("button");
    button.textContent = String(n);
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => {
      const { sx, sy } = state.doc;
      commit(subdivide(state.doc, axis === "sx" ? n : sx, axis === "sy" ? n : sy));
    });
    group.append(button);
  }
  return () => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(Number(b.textContent) === state.doc[axis])));
}
const divisionSyncs = [divisionButtons("#sx", "sx"), divisionButtons("#sy", "sy")];

function resizeFromInputs() {
  const clamp = (value: string, fallback: number) => Math.min(MAX_SIDE, Math.max(1, Math.round(Number(value)) || fallback));
  commit(resize(state.doc, clamp(colsInput.value, state.doc.cols), clamp(rowsInput.value, state.doc.rows)));
}
colsInput.addEventListener("change", resizeFromInputs);
rowsInput.addEventListener("change", resizeFromInputs);

const ZOOM = { min: 16, max: 96, step: 8, normal: 72 } as const;

function zoomBy(steps: number) {
  state.zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, Math.round(state.zoom / ZOOM.step + steps) * ZOOM.step));
  changed();
}
q("#zoomOut").addEventListener("click", () => zoomBy(-1));
q("#zoomIn").addEventListener("click", () => zoomBy(1));

const gridButton = q("#grid");
gridButton.addEventListener("click", () => {
  state.grid = !state.grid;
  changed();
});

const bgInput = q<HTMLInputElement>("#bg");
bgInput.addEventListener("input", () => {
  state.background = bgInput.value;
  changed();
});

const importText = q<HTMLTextAreaElement>("#importText");
q("#load").addEventListener("click", () => {
  if (!importText.value.trim()) return;
  const { doc, unknown } = fromText(importText.value, state.color, state.doc.sx, state.doc.sy);
  commit(doc);
  noteEl.textContent = unknown.length ? `Not block characters, left empty: ${unknown.join(" ")}` : "";
});

// ── Background image ───────────────────────────────────────────────────────

const MAX_IMAGE_SIDE = 1000;

/** Reads a file into a reference: shrunk to a sane size, and kept as a data URL so it can be saved and exported. */
async function loadReference(file: File) {
  if (!file.type.startsWith("image/")) {
    noteEl.textContent = `${file.name} is not an image.`;
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const shrink = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * shrink));
    const height = Math.max(1, Math.round(image.naturalHeight * shrink));
    const scratch = document.createElement("canvas");
    scratch.width = width;
    scratch.height = height;
    scratch.getContext("2d")!.drawImage(image, 0, 0, width, height);
    const jpeg = file.type === "image/jpeg";
    state.reference = {
      src: scratch.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.9),
      width,
      height,
      opacity: 0.5,
      visible: true,
      ...DEFAULT_PLACEMENT,
    };
    state.tool = "move";
    noteEl.textContent = "";
    changed();
  } catch {
    noteEl.textContent = `${file.name} could not be read as an image.`;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const imageFile = q<HTMLInputElement>("#imageFile");
imageFile.addEventListener("change", () => {
  const file = imageFile.files?.[0];
  if (file) void loadReference(file);
  imageFile.value = "";
});

q("#imageRemove").addEventListener("click", () => {
  state.reference = null;
  if (state.tool === "move") state.tool = "pen";
  changed();
});

/** Binds a range input to one number of the reference, scaled between the input and the state. */
function bindRange(selector: string, read: (reference: Reference) => number, write: (reference: Reference, value: number) => void) {
  const input = q<HTMLInputElement>(selector);
  input.addEventListener("input", () => {
    if (!state.reference) return;
    write(state.reference, Number(input.value));
    changed();
  });
  return () => {
    if (state.reference) input.value = String(Math.round(read(state.reference)));
  };
}

const rangeSyncs = [
  bindRange("#imageOpacity", (r) => r.opacity * 100, (r, v) => (r.opacity = v / 100)),
  bindRange("#imageScale", (r) => r.scale * 100, (r, v) => (r.scale = v / 100)),
  bindRange("#imageX", (r) => r.x * 100, (r, v) => (r.x = v / 100)),
  bindRange("#imageY", (r) => r.y * 100, (r, v) => (r.y = v / 100)),
];

const imageShow = q("#imageShow");
imageShow.addEventListener("click", () => {
  if (state.reference) state.reference.visible = !state.reference.visible;
  changed();
});

const fitButtons = document.querySelectorAll<HTMLButtonElement>("[data-fit]");
fitButtons.forEach((button) => {
  button.setAttribute("role", "radio");
  button.addEventListener("click", () => {
    if (state.reference) state.reference.mode = button.dataset.fit as FitMode;
    changed();
  });
});

q("#imageReset").addEventListener("click", () => {
  if (state.reference) Object.assign(state.reference, DEFAULT_PLACEMENT);
  changed();
});

// An image dropped on the canvas, or pasted anywhere outside a text field.
const stageEl = q(".stage");
stageEl.addEventListener("dragover", (event) => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  stageEl.classList.add("dropping");
});
stageEl.addEventListener("dragleave", () => stageEl.classList.remove("dropping"));
stageEl.addEventListener("drop", (event) => {
  event.preventDefault();
  stageEl.classList.remove("dropping");
  const file = event.dataTransfer?.files[0];
  if (file) void loadReference(file);
});
window.addEventListener("paste", (event) => {
  if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
  const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
  if (file) {
    event.preventDefault();
    void loadReference(file);
  }
});

// ── Output ─────────────────────────────────────────────────────────────────

const extendedInput = q<HTMLInputElement>("#extended");
extendedInput.addEventListener("change", () => {
  state.extended = extendedInput.checked;
  changed();
});
const svgBgInput = q<HTMLInputElement>("#svgBg");
svgBgInput.addEventListener("change", () => {
  state.svgBackground = svgBgInput.checked;
  changed();
});

const svgImageInput = q<HTMLInputElement>("#svgImage");
svgImageInput.addEventListener("change", () => {
  state.svgImage = svgImageInput.checked;
  changed();
});

document.querySelectorAll<HTMLButtonElement>("[data-format]").forEach((button) =>
  button.addEventListener("click", () => {
    state.format = button.dataset.format as Format;
    changed();
  }),
);

const FILES: Record<Format, { name: string; type: string }> = {
  svg: { name: "art.svg", type: "image/svg+xml" },
  text: { name: "art.txt", type: "text/plain" },
  ansi: { name: "art.ansi", type: "text/plain" },
  html: { name: "art.html", type: "text/html" },
};

function renderOutput() {
  const { doc, format } = state;
  const rendered = render(doc, { extended: state.extended });
  const { reference } = state;
  const svg = toSvg(doc, {
    background: state.svgBackground ? state.background : null,
    image: state.svgImage && reference?.visible ? { href: reference.src, opacity: reference.opacity, box: referenceBox(reference) } : null,
  });
  const html = toHtml(rendered);
  const font = `font:20px/normal 'JetBrains Mono',monospace`;

  let source: string;
  switch (format) {
    case "svg":
      source = svg;
      break;
    case "text":
      source = toText(rendered);
      break;
    case "ansi":
      source = toAnsi(rendered);
      break;
    case "html":
      source = `<pre style="${font};color:#dde3ea;background:${state.background}">${html}</pre>`;
      break;
  }
  outputEl.value = source;
  // The preview is built from our own output, whose only markup is spans and an SVG.
  previewEl.style.background = state.background;
  previewEl.innerHTML = format === "svg" ? svg : `<pre style="color:#dde3ea">${html}</pre>`;

  const notes: string[] = [];
  if (format !== "svg" && rendered.approximated) {
    notes.push(`${rendered.approximated} character${rendered.approximated === 1 ? "" : "s"} could not be drawn exactly: no block character and two colours make that shape.`);
  }
  if (format === "text") notes.push("Colours are left out of plain text.");
  noteEl.textContent = notes.join(" ");
}

async function copy() {
  try {
    await navigator.clipboard.writeText(outputEl.value);
  } catch {
    outputEl.select();
    document.execCommand("copy");
  }
  const button = q("#copy");
  button.classList.add("copied");
  window.setTimeout(() => button.classList.remove("copied"), 1200);
}
q("#copy").addEventListener("click", () => void copy());

q("#download").addEventListener("click", () => {
  const { name, type } = FILES[state.format];
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([outputEl.value], { type: `${type};charset=utf-8` }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
});

// ── Keyboard ───────────────────────────────────────────────────────────────

window.addEventListener("keydown", (event) => {
  const target = event.target;
  if (target instanceof HTMLElement && target.closest("input:not([type=color]):not([type=checkbox]):not([type=range]), textarea, select")) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && key === "y") {
    event.preventDefault();
    redo();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (key === "+" || key === "=") return zoomBy(1);
  if (key === "-") return zoomBy(-1);
  if (key === "g") {
    state.grid = !state.grid;
    changed();
    return;
  }
  const tools: Record<string, Tool> = { p: "pen", e: "eraser", f: "fill", i: "pick", m: "move" };
  if (tools[key] && (key !== "m" || state.reference)) {
    state.tool = tools[key];
    changed();
  }
});

// ── Sync ───────────────────────────────────────────────────────────────────

let queued = false;
let saveTimer = 0;

/** Saving writes the image too, so a drag of it saves once it has settled. */
function scheduleSave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => save(state), 300);
}

/** Brings every control and view in line with the state, once per frame. */
function changed() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    sync();
  });
}

function sync() {
  const { doc } = state;
  colorInput.value = state.color;
  q("#colorHex").textContent = state.color;
  renderSwatches();
  document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === state.tool)));
  document.querySelectorAll<HTMLButtonElement>("[data-format]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.format === state.format)));
  q<HTMLButtonElement>("#undo").disabled = past.length === 0;
  q<HTMLButtonElement>("#redo").disabled = future.length === 0;
  colsInput.value = String(doc.cols);
  rowsInput.value = String(doc.rows);
  for (const syncDivisions of divisionSyncs) syncDivisions();
  q("#zoomValue").textContent = `${Math.round((state.zoom / ZOOM.normal) * 100)}%`;
  q<HTMLButtonElement>("#zoomOut").disabled = state.zoom <= ZOOM.min;
  q<HTMLButtonElement>("#zoomIn").disabled = state.zoom >= ZOOM.max;
  gridButton.setAttribute("aria-pressed", String(state.grid));
  bgInput.value = state.background;
  extendedInput.checked = state.extended;
  svgBgInput.checked = state.svgBackground;
  q("#svgBgRow").hidden = state.format !== "svg";
  q("#svgImageRow").hidden = state.format !== "svg" || !state.reference;
  svgImageInput.checked = state.svgImage;
  const { reference } = state;
  syncReferenceImage();
  q("#moveTool").hidden = !reference;
  q("#imageActions").hidden = !reference;
  q("#imageControls").hidden = !reference;
  q("#imageDrop").hidden = !!reference;
  if (reference) {
    imageShow.setAttribute("aria-pressed", String(reference.visible));
    imageShow.title = reference.visible ? "Hide the image" : "Show the image";
    fitButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.fit === reference.mode)));
    for (const syncRange of rangeSyncs) syncRange();
  }
  canvas.style.cursor = state.tool === "move" ? "move" : "crosshair";
  q("#extended").closest("label")!.hidden = state.format === "svg";
  draw();
  renderOutput();
  scheduleSave();
}

window.addEventListener("resize", draw);
sync();
