import { inflateSync } from "node:zlib";

export interface Rgba {
  width: number;
  height: number;
  /** RGBA, four bytes per pixel, row by row. */
  data: Uint8Array;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Decodes the simulator's screenshots: 8-bit, non-interlaced grey, RGB or RGBA PNGs. */
export function decodePng(bytes: Uint8Array): Rgba {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Uint8Array[] = [];
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const depth = body[8];
      colorType = body[9] ?? 0;
      if (depth !== 8 || body[12] !== 0 || CHANNELS[colorType] === undefined) {
        throw new Error(`unsupported PNG: depth ${depth}, color type ${colorType}`);
      }
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const channels = CHANNELS[colorType] as number;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] as number;
      const left = x >= channels ? (pixels[y * stride + x - channels] as number) : 0;
      const up = y > 0 ? (pixels[(y - 1) * stride + x] as number) : 0;
      const upLeft =
        x >= channels && y > 0 ? (pixels[(y - 1) * stride + x - channels] as number) : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const c = (k: number) => pixels[i * channels + k] as number;
    if (channels === 1 || channels === 2) {
      data.set([c(0), c(0), c(0), channels === 2 ? c(1) : 255], i * 4);
    } else {
      data.set([c(0), c(1), c(2), channels === 4 ? c(3) : 255], i * 4);
    }
  }
  return { width, height, data };
}

/** How many pixels inside the box carry visible ink (green over 40 and not transparent). */
export function litPixels(
  image: Rgba,
  box: { x: number; y: number; width: number; height: number },
): number {
  let lit = 0;
  for (let y = box.y; y < Math.min(image.height, box.y + box.height); y++) {
    for (let x = box.x; x < Math.min(image.width, box.x + box.width); x++) {
      const i = (y * image.width + x) * 4;
      if ((image.data[i + 3] as number) > 40 && (image.data[i + 1] as number) > 40) lit++;
    }
  }
  return lit;
}

/** The first row inside the band that carries visible ink, or null if the band is empty. */
export function firstInkRow(
  image: Rgba,
  box: { x: number; y: number; width: number; height: number },
): number | null {
  for (let y = box.y; y < Math.min(image.height, box.y + box.height); y++) {
    if (litPixels(image, { x: box.x, y, width: box.width, height: 1 }) > 0) return y;
  }
  return null;
}
