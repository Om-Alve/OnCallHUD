/** Input level of signed 16-bit little-endian PCM, 0 at -70 dBFS and below to 1 at full scale.
 * A quiet room on the simulator's microphone measured about -64 dBFS, so the meter flickers just
 * above empty while the wearer is silent and speech (about -30 dBFS) fills more than half of it. */
const FLOOR_DB = 70;

export function pcmLevel(pcm: Uint8Array): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples);
  if (rms === 0) return 0;
  const level = (20 * Math.log10(rms) + FLOOR_DB) / FLOOR_DB;
  return Math.round(Math.max(0, Math.min(1, level)) * 100) / 100;
}

/** The recording as one buffer, cut to whole samples and at most `maxBytes`. */
export function joinPcm(chunks: Uint8Array[], maxBytes: number): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const length = Math.min(total, maxBytes) & ~1;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= length) break;
    const part = chunk.subarray(0, length - offset);
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // Chunks keep String.fromCharCode under the engine's argument limit.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Hosts deliver audioPcm as bytes, a number array or base64, depending on the JSON bridge. */
export function pcmBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (Array.isArray(raw)) return Uint8Array.from(raw as number[]);
  if (typeof raw === "string") {
    try {
      return Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
    } catch {
      return null;
    }
  }
  return null;
}
