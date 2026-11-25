const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_STORED_BLOCK = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class ByteWriter {
  private readonly parts: number[] = [];

  u8(value: number): void {
    this.parts.push(value & 0xff);
  }

  u16le(value: number): void {
    this.u8(value);
    this.u8(value >>> 8);
  }

  u32be(value: number): void {
    this.u8(value >>> 24);
    this.u8(value >>> 16);
    this.u8(value >>> 8);
    this.u8(value);
  }

  bytes(values: ArrayLike<number>): void {
    for (let i = 0; i < values.length; i++) this.parts.push(values[i] as number);
  }

  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function zlibStored(data: Uint8Array): Uint8Array {
  const out = new ByteWriter();
  // CMF 0x78 (deflate, 32K window), FLG 0x01 makes the header a multiple of 31.
  out.u8(0x78);
  out.u8(0x01);
  let offset = 0;
  do {
    const len = Math.min(MAX_STORED_BLOCK, data.length - offset);
    const final = offset + len >= data.length;
    out.u8(final ? 1 : 0);
    out.u16le(len);
    out.u16le(~len & 0xffff);
    out.bytes(data.subarray(offset, offset + len));
    offset += len;
  } while (offset < data.length);
  out.u32be(adler32(data));
  return out.toUint8Array();
}

function writeChunk(out: ByteWriter, type: string, data: Uint8Array): void {
  const typed = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) typed[i] = type.charCodeAt(i);
  typed.set(data, 4);
  out.u32be(data.length);
  out.bytes(typed);
  out.u32be(crc32(typed));
}

export function encodeGrayPng(pixels: Uint8Array, width: number, height: number): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`encodeGrayPng: invalid size ${width}x${height}`);
  }
  if (pixels.length !== width * height) {
    throw new Error(
      `encodeGrayPng: expected ${width * height} pixels for ${width}x${height}, got ${pixels.length}`,
    );
  }

  const header = new ByteWriter();
  header.u32be(width);
  header.u32be(height);
  header.bytes([8, 0, 0, 0, 0]);

  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }

  const out = new ByteWriter();
  out.bytes(SIGNATURE);
  writeChunk(out, "IHDR", header.toUint8Array());
  writeChunk(out, "IDAT", zlibStored(raw));
  writeChunk(out, "IEND", new Uint8Array(0));
  return out.toUint8Array();
}
