/**
 * Where a background image sits behind the picture. The picture is a box of
 * `w` × `h` (in em, at a terminal cell's proportions); the image is fitted to
 * it, then scaled and shifted. Everything is in the picture's own units, so
 * the canvas (pixels) and the SVG export (sections) read the same box.
 */

export type FitMode = "contain" | "cover" | "stretch";

export const FIT_MODES: readonly FitMode[] = ["contain", "cover", "stretch"];

export interface Placement {
  /** `contain` fits the whole image, `cover` fills the picture, `stretch` ignores the image's proportions. */
  mode: FitMode;
  /** On top of the fit: 1 is as fitted. */
  scale: number;
  /** Where the image's centre is, from the picture's centre, as a fraction of the picture's size. */
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const DEFAULT_PLACEMENT: Placement = { mode: "contain", scale: 1, x: 0, y: 0 };

export function placeImage(image: Size, picture: Size, { mode, scale, x, y }: Placement): Box {
  let w: number;
  let h: number;
  if (mode === "stretch") {
    w = picture.w;
    h = picture.h;
  } else {
    const fit = (mode === "contain" ? Math.min : Math.max)(picture.w / image.w, picture.h / image.h);
    w = image.w * fit;
    h = image.h * fit;
  }
  w *= scale;
  h *= scale;
  return { x: picture.w / 2 + x * picture.w - w / 2, y: picture.h / 2 + y * picture.h - h / 2, w, h };
}
