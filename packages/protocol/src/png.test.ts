import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { encodeGrayPng } from "./png";

function decodeGrayPng(png: Uint8Array): { width: number; height: number; pixels: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: number[] = [];
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      expect([...data.subarray(8)]).toEqual([8, 0, 0, 0, 0]);
    }
    if (type === "IDAT") idat.push(...data);
    offset += 12 + length;
  }
  const raw = inflateSync(Uint8Array.from(idat));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width + 1)]).toBe(0);
    pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, pixels };
}

describe("encodeGrayPng", () => {
  it("starts with the PNG signature", () => {
    const png = encodeGrayPng(new Uint8Array([0, 255]), 2, 1);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it("round-trips pixels through zlib inflate and filter 0", () => {
    const pixels = Uint8Array.from({ length: 3 * 2 }, (_, i) => i * 17);
    const decoded = decodeGrayPng(encodeGrayPng(pixels, 3, 2));
    expect(decoded.width).toBe(3);
    expect(decoded.height).toBe(2);
    expect([...decoded.pixels]).toEqual([0, 17, 34, 51, 68, 85]);
  });

  it("round-trips an image larger than one stored deflate block", () => {
    const width = 300;
    const height = 250;
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => (i * 7) % 256);
    const decoded = decodeGrayPng(encodeGrayPng(pixels, width, height));
    expect(decoded.pixels).toEqual(pixels);
  });

  it("throws when the pixel count does not match the size", () => {
    expect(() => encodeGrayPng(new Uint8Array(5), 2, 3)).toThrow(
      "encodeGrayPng: expected 6 pixels for 2x3, got 5",
    );
  });
});
