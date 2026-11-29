import { media, type Rect } from "../../../media";

/** The front render; every layer of the art is placed in its pixels, so it stays on the lens. */
export const front = media.even.g2Front;

/**
 * The part of the render the hero can ever show (x 0-1100: the left lens, the bridge and the start
 * of the right lens), at its own resolution and upscaled 2x with a mild sharpen for dense screens.
 */
export const crop = {
  width: 1100,
  height: front.height,
  src: "/media/even/hero/g2-front-left-1100.webp",
  srcSet:
    "/media/even/hero/g2-front-left-1100.webp 1100w, /media/even/hero/g2-front-left-2200.webp 2200w",
} as const;

/** The opening of the left lens as an alpha mask, cropped to `front.lensLeft`. */
export const lensMask = "/media/even/hero/g2-front-lens-left-mask.png";

/**
 * Where the display sits in the lens, in the render's pixels: most of the opening's width, over
 * the folded temple behind the glass, with the "Even G2" lettering left clear above it.
 */
export const display: Rect = { x: 316, y: 266, width: 520, height: 260 };

/** A rectangle as CSS percentages of the render, for a layer inside a box the render's size. */
export function place(rect: Rect) {
  return {
    left: `${(rect.x / front.width) * 100}%`,
    top: `${(rect.y / front.height) * 100}%`,
    width: `${(rect.width / front.width) * 100}%`,
    height: `${(rect.height / front.height) * 100}%`,
  };
}

const lens = front.lensLeft;

/**
 * The render's box, sized and placed from three custom properties set on its container:
 * `--lens` (the opening's width), `--lens-x` (its left edge) and `--lens-y` (its centre line).
 */
export const stageStyle = {
  width: `calc(var(--lens) * ${front.width / lens.width})`,
  aspectRatio: `${front.width} / ${front.height}`,
  left: `calc(var(--lens-x) - var(--lens) * ${lens.x / lens.width})`,
  top: `calc(var(--lens-y) - var(--lens) * ${(lens.y + lens.height / 2) / lens.width})`,
} as const;
