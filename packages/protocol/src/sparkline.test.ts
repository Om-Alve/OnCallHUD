import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encodeGrayPng } from "./png";
import { renderSparkline } from "./sparkline";

const WIDTH = 288;
const HEIGHT = 144;
const INCIDENT_SERIES = [2, 3, 2, 4, 3, 5, 4, 6, 9, 14, 22, 31, 38, 42, 40];
const GOLDEN = `${import.meta.dirname}/__golden__/sparkline-incident.png`;

function pixelAt(pixels: Uint8Array, x: number, y: number): number {
  return pixels[y * WIDTH + x] as number;
}

function topmostLitRow(pixels: Uint8Array, x: number): number {
  for (let y = 0; y < HEIGHT; y++) if (pixelAt(pixels, x, y) > 0) return y;
  return -1;
}

function litRows(pixels: Uint8Array, x: number): number[] {
  const rows: number[] = [];
  for (let y = 0; y < HEIGHT; y++) if (pixelAt(pixels, x, y) > 0) rows.push(y);
  return rows;
}

function litPixelsAbove(pixels: Uint8Array, row: number, xFrom: number, xTo: number): number {
  let count = 0;
  for (let y = 0; y < row; y++) {
    for (let x = xFrom; x <= xTo; x++) if (pixelAt(pixels, x, y) > 0) count++;
  }
  return count;
}

describe("renderSparkline", () => {
  it("returns one 16-level greyscale byte per pixel of the 288x144 container", () => {
    const pixels = renderSparkline(INCIDENT_SERIES);
    expect(pixels.length).toBe(288 * 144);
    expect(pixels.every((p) => p % 17 === 0)).toBe(true);
    expect(Math.max(...pixels)).toBe(255);
  });

  it("honours a custom size", () => {
    expect(renderSparkline([1, 2, 3], { width: 100, height: 40 }).length).toBe(4000);
  });

  // Tolerance zero: on a straight ramp the top edge must never step down, measured left of the marker.
  it("keeps the top edge of a rising ramp moving up from left to right", () => {
    const pixels = renderSparkline(Array.from({ length: 15 }, (_, i) => i));
    for (let x = 4; x <= 270; x++) {
      expect(topmostLitRow(pixels, x)).toBeLessThanOrEqual(topmostLitRow(pixels, x - 1));
    }
    expect(topmostLitRow(pixels, 3)).toBe(138);
    expect(topmostLitRow(pixels, 279)).toBe(4);
  });

  it("draws only the baseline for an empty series", () => {
    const pixels = renderSparkline([]);
    expect(litPixelsAbove(pixels, 139, 0, 287)).toBe(0);
    expect(litRows(pixels, 100)).toEqual([139]);
    expect(pixelAt(pixels, 100, 139)).toBe(85);
  });

  // The marker dot sits on the baseline at x=279 and rises 4 rows; the columns left of it must stay dark.
  it("draws the line on the baseline for an all-zero series", () => {
    const pixels = renderSparkline(new Array(15).fill(0));
    expect(litPixelsAbove(pixels, 138, 0, 271)).toBe(0);
    expect(litRows(pixels, 100)).toEqual([138, 139, 140]);
    expect(pixelAt(pixels, 100, 139)).toBe(255);
  });

  it("draws a single point as a flat line at the top of the scale", () => {
    const pixels = renderSparkline([7]);
    for (const x of [10, 100, 200]) expect(topmostLitRow(pixels, x)).toBe(7);
    expect(pixelAt(pixels, 100, 8)).toBe(255);
    expect(pixelAt(pixels, 279, 8)).toBe(255);
  });

  // Tolerance: the brightest column lies within 3 px of the spike at x = 3 + 7/14 * 276 = 141.
  it("puts the brightest columns at the spike", () => {
    const series = new Array(15).fill(0);
    series[7] = 10;
    const pixels = renderSparkline(series);
    let best = -1;
    let bestSum = -1;
    for (let x = 0; x < WIDTH; x++) {
      let sum = 0;
      for (let y = 0; y < HEIGHT; y++) sum += pixelAt(pixels, x, y);
      if (sum > bestSum) {
        bestSum = sum;
        best = x;
      }
    }
    expect(Math.abs(best - 141)).toBeLessThanOrEqual(3);
    expect(topmostLitRow(pixels, 141)).toBe(7);
  });

  it("treats NaN, negative and infinite values as zero", () => {
    const dirty = [3, Number.NaN, 8, -4, Number.POSITIVE_INFINITY, 5, Number.NEGATIVE_INFINITY, 9];
    const clean = [3, 0, 8, 0, 0, 5, 0, 9];
    expect(renderSparkline(dirty)).toEqual(renderSparkline(clean));
  });

  // A one-sample spike in 10000 points lands at x = 3 + 0.6 * 276 ~ 169 and must reach the top row of the scale.
  it("keeps a one-sample spike when downsampling a long series", () => {
    const series = new Array(10_000).fill(1);
    series[6000] = 100;
    const pixels = renderSparkline(series);
    const tops = Array.from({ length: 11 }, (_, i) => topmostLitRow(pixels, 164 + i));
    expect(Math.min(...tops)).toBe(7);
  });

  it("matches the committed golden image for the incident series", () => {
    const png = encodeGrayPng(renderSparkline(INCIDENT_SERIES), WIDTH, HEIGHT);
    if (process.env.UPDATE_GOLDEN === "1") writeFileSync(GOLDEN, png);
    expect(png).toEqual(new Uint8Array(readFileSync(GOLDEN)));
  });
});
