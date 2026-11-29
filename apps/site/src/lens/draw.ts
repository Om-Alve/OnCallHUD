// Draws a plugin `Page` the way the Even Hub simulator draws the G2's lens: containers composited
// in order into a 576 x 288 buffer of grey levels, shown as pure green light whose opacity follows
// the simulator's 4-bit ramp. Nothing here touches React, so it also works on its own.
import type { Frame, ImageContainer, Page, TextContainer } from "../sim/contract";
import { BASE_LINE, LINE_HEIGHT, layoutLine, wrapLines } from "./font";

export const LENS_WIDTH = 576;
export const LENS_HEIGHT = 288;

/** The simulator's ink: pure green, its brightness carried by alpha. */
export const LENS_RGB = [0, 255, 0] as const;

/**
 * The opacity the simulator gives each 4-bit grey level, sampled from its screenshots. It is not
 * linear: level 9 and above are already full.
 */
export const LEVEL_ALPHA: readonly number[] = [
  0, 96, 131, 157, 179, 197, 214, 230, 244, 255, 255, 255, 255, 255, 255, 255,
];

/**
 * The 4-bit level a text container's `brightness` (0-4) draws in. Solid strokes then show the
 * peaks the notes measured (131, 179, 197, 230, 255), and the antialiased edges of the symbol
 * glyphs match the screenshots level for level.
 */
export const BRIGHTNESS_LEVEL: readonly number[] = [2, 4, 5, 7, 9];

/** The first line's top is the container's top; LVGL puts the baseline this far below it. */
const ASCENT = LINE_HEIGHT - BASE_LINE;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function clipBox(x: number, y: number, width: number, height: number): Box {
  return {
    x0: Math.max(0, x),
    y0: Math.max(0, y),
    x1: Math.min(LENS_WIDTH, x + width),
    y1: Math.min(LENS_HEIGHT, y + height),
  };
}

/** Mixes grey `value` (0-255) at opacity `opa` (0-255) over what is there, as LVGL does. */
function blend(buffer: Uint8Array, i: number, value: number, opa: number): void {
  const under = buffer[i] ?? 0;
  buffer[i] = (value * opa + under * (255 - opa)) >> 8;
}

function drawBorder(buffer: Uint8Array, box: Box, c: TextContainer, frame: Frame): void {
  const width = frame.borderWidth;
  if (width <= 0) return;
  const value = Math.min(15, Math.max(0, frame.borderColor)) * 17;
  if (value === 0) return;
  const radius = Math.min(frame.borderRadius, c.width / 2, c.height / 2);
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      // Distance inside the rounded rectangle, measured at the pixel's centre.
      const px = x + 0.5 - c.x;
      const py = y + 0.5 - c.y;
      const dx = Math.max(radius - px, px - (c.width - radius), 0);
      const dy = Math.max(radius - py, py - (c.height - radius), 0);
      const corner = dx > 0 && dy > 0;
      const inside = corner
        ? radius - Math.hypot(dx, dy)
        : Math.min(px, py, c.width - px, c.height - py);
      const outer = Math.min(1, Math.max(0, inside + 0.5));
      const inner = Math.min(1, Math.max(0, inside - width + 0.5));
      const coverage = corner ? outer - inner : inside < width ? 1 : 0;
      if (coverage > 0) blend(buffer, y * LENS_WIDTH + x, value, Math.round(coverage * 255));
    }
  }
}

function drawText(buffer: Uint8Array, c: TextContainer): void {
  const box = clipBox(c.x, c.y, c.width, c.height);
  if (c.frame !== undefined) drawBorder(buffer, box, c, c.frame);
  if (c.content.length === 0) return;
  const inset = c.frame === undefined ? 0 : c.frame.borderWidth + c.frame.padding;
  const left = c.x + inset;
  const top = c.y + inset;
  const color = (BRIGHTNESS_LEVEL[c.brightness] ?? 9) * 17;
  const lines = wrapLines(c.content, c.width - 2 * inset);
  lines.forEach((line, row) => {
    const baseline = top + row * LINE_HEIGHT + ASCENT;
    if (baseline - LINE_HEIGHT >= box.y1) return;
    for (const { x, glyph } of layoutLine(line).glyphs) {
      if (glyph === null || glyph.width === 0) continue;
      const gx = left + x + glyph.offsetX;
      const gy = baseline - glyph.height - glyph.offsetY;
      for (let row2 = 0; row2 < glyph.height; row2++) {
        const y = gy + row2;
        if (y < box.y0 || y >= box.y1) continue;
        for (let col = 0; col < glyph.width; col++) {
          const px = gx + col;
          if (px < box.x0 || px >= box.x1) continue;
          const level = glyph.pixels[row2 * glyph.width + col] ?? 0;
          if (level > 0) blend(buffer, y * LENS_WIDTH + px, color, level * 17);
        }
      }
    }
  });
}

function drawImage(buffer: Uint8Array, c: ImageContainer): void {
  const box = clipBox(c.x, c.y, c.width, c.height);
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      buffer[y * LENS_WIDTH + x] = c.pixels[(y - c.y) * c.width + (x - c.x)] ?? 0;
    }
  }
}

/** The page as the lens's framebuffer: one grey value (0-255) a pixel, row by row. */
export function rasterize(page: Page): Uint8Array {
  const buffer = new Uint8Array(LENS_WIDTH * LENS_HEIGHT);
  for (const c of page.containers) {
    if (c.kind === "text") drawText(buffer, c);
    else drawImage(buffer, c);
  }
  return buffer;
}

/** The framebuffer as RGBA pixels: green, with the simulator's opacity for each 4-bit level. */
export function toRgba(buffer: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(buffer.length * 4);
  for (let i = 0; i < buffer.length; i++) {
    const alpha = LEVEL_ALPHA[(buffer[i] ?? 0) >> 4] ?? 0;
    if (alpha === 0) continue;
    rgba[i * 4] = LENS_RGB[0];
    rgba[i * 4 + 1] = LENS_RGB[1];
    rgba[i * 4 + 2] = LENS_RGB[2];
    rgba[i * 4 + 3] = alpha;
  }
  return rgba;
}

export interface DrawOptions {
  /** The soft bloom of emitted light around strokes. */
  glow?: boolean;
}

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function surface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context(canvas: Surface): Context2D {
  const ctx = canvas.getContext("2d") as Context2D | null;
  if (ctx === null) throw new Error("no 2d context");
  return ctx;
}

let lensPixels: Surface | null = null;
let upscaled: { canvas: Surface; factor: number } | null = null;

/** The page at the lens's own 576 x 288, on a canvas kept between calls. */
function lensSurface(page: Page): Surface {
  lensPixels ??= surface(LENS_WIDTH, LENS_HEIGHT);
  const ctx = context(lensPixels);
  ctx.putImageData(new ImageData(toRgba(rasterize(page)), LENS_WIDTH, LENS_HEIGHT), 0, 0);
  return lensPixels;
}

/**
 * The lens pixels ready to be drawn at `scale`. Up close, each lens pixel is first blown up to a
 * whole number of device pixels with no smoothing, so strokes stay square and even, and only that
 * is smoothed to the final size; small, the plain 576 x 288 is smoothed down.
 */
function scaledSource(source: Surface, scale: number): Surface {
  if (scale <= 1) return source;
  const factor = Math.ceil(scale);
  if (upscaled?.factor !== factor) {
    upscaled = { canvas: surface(LENS_WIDTH * factor, LENS_HEIGHT * factor), factor };
  }
  const ctx = context(upscaled.canvas);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, upscaled.canvas.width, upscaled.canvas.height);
  ctx.drawImage(source, 0, 0, upscaled.canvas.width, upscaled.canvas.height);
  return upscaled.canvas;
}

/**
 * Draws `page` filling `ctx`'s canvas, which should be 2:1. Clears the canvas first and paints
 * only green light with alpha, so the result can be composited over anything.
 */
export function drawPage(ctx: Context2D, page: Page, options: DrawOptions = {}): void {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, width, height);
  if (page.containers.length === 0 || width === 0 || height === 0) {
    ctx.restore();
    return;
  }
  const scale = width / LENS_WIDTH;
  const source = scaledSource(lensSurface(page), scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = scale <= 1 ? "high" : "medium";

  // The bloom: the shadow of a copy drawn off the canvas, so only the blurred light lands. Below
  // about half size it would only smear strokes a pixel wide, so it fades out there.
  const glowStrength = options.glow === false ? 0 : Math.min(1, Math.max(0, (scale - 0.4) / 0.6));
  if (glowStrength > 0) {
    ctx.save();
    ctx.shadowColor = `rgba(0, 255, 0, ${0.55 * glowStrength})`;
    ctx.shadowBlur = Math.max(1, 2.2 * scale);
    ctx.shadowOffsetX = width + 64;
    ctx.drawImage(source, -width - 64, 0, width, height);
    ctx.restore();
  }
  ctx.drawImage(source, 0, 0, width, height);
  // Smaller than the lens, a stroke one lens pixel wide covers less than a device pixel and fades;
  // adding the light again keeps a small lens about as bright as the real one looks.
  const extra = Math.min(2, Math.max(0, Math.ceil(1 / scale) - 1));
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < extra; i++) ctx.drawImage(source, 0, 0, width, height);
  ctx.restore();
}
