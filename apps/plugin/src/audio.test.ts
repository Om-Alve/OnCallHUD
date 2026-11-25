import { describe, expect, it } from "vitest";
import { joinPcm, pcmBytes, pcmLevel, toBase64 } from "./audio";

/** 100 ms of a 1 kHz sine at 16 kHz with the given peak amplitude, as little-endian int16 PCM. */
function sine(amplitude: number): Uint8Array {
  const bytes = new Uint8Array(1600 * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < 1600; i++) {
    view.setInt16(i * 2, Math.round(amplitude * Math.sin((2 * Math.PI * 1000 * i) / 16000)), true);
  }
  return bytes;
}

describe("pcmLevel", () => {
  it("is 0 for silence and for no samples", () => {
    expect(pcmLevel(new Uint8Array(3200))).toBe(0);
    expect(pcmLevel(new Uint8Array(0))).toBe(0);
  });

  it("is 0.96 for a full-scale sine (-3 dBFS) and 0.87 for a half-scale one (-9 dBFS)", () => {
    expect(pcmLevel(sine(32767))).toBe(0.96);
    expect(pcmLevel(sine(16384))).toBe(0.87);
  });

  it("is 0.57 for speech-like -30 dBFS, 0.09 for a quiet room and 0 below -70 dBFS", () => {
    expect(pcmLevel(sine(32767 * Math.SQRT2 * 10 ** (-30 / 20)))).toBe(0.57);
    expect(pcmLevel(sine(32767 * Math.SQRT2 * 10 ** (-64 / 20)))).toBe(0.09);
    expect(pcmLevel(sine(7))).toBe(0);
  });
});

describe("joinPcm", () => {
  it("joins chunks and cuts at the cap to whole samples", () => {
    const chunks = [new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8])];
    expect(Array.from(joinPcm(chunks, 100))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(joinPcm(chunks, 7))).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("toBase64 and pcmBytes", () => {
  it("round-trip bytes and accept the bridge's three shapes", () => {
    const bytes = new Uint8Array([0, 1, 254, 255, 128]);
    expect(toBase64(bytes)).toBe("AAH+/4A=");
    expect(Array.from(pcmBytes("AAH+/4A=") ?? [])).toEqual([0, 1, 254, 255, 128]);
    expect(Array.from(pcmBytes([0, 1, 254]) ?? [])).toEqual([0, 1, 254]);
    expect(pcmBytes(bytes)).toBe(bytes);
    expect(pcmBytes(undefined)).toBe(null);
  });

  it("encodes a 10 s recording in one string", () => {
    expect(toBase64(new Uint8Array(320_000))).toHaveLength(426_668);
  });
});
