// Speaks a sentence with macOS's `say` and converts it to the plugin's recording format:
// 16 kHz mono signed 16-bit little-endian PCM, without the WAV header.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SPOKEN_INSTRUCTION = "Also log a warning to Sentry before returning 400";

function dataChunk(wav: Buffer): Uint8Array {
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === "data") return new Uint8Array(wav.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  throw new Error("afconvert wrote a WAV file without a data chunk");
}

export function spokenPcm(sentence = SPOKEN_INSTRUCTION): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "oncall-hud-voice-"));
  try {
    const aiff = join(dir, "spoken.aiff");
    const wav = join(dir, "spoken.wav");
    execFileSync("say", ["-o", aiff, sentence]);
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
    return dataChunk(readFileSync(wav));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
