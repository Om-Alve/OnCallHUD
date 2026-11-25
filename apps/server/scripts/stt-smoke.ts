// Sends one spoken sentence through DeepgramTranscriber with the real key and prints what came
// back and how long the round trip took. Run it by hand; it is not part of `pnpm check`.
import { VOICE_SAMPLE_RATE } from "@oncall-hud/protocol";
import { loadVoiceConfig } from "../src/config";
import { DeepgramTranscriber } from "../src/deepgram";
import { SPOKEN_INSTRUCTION, spokenPcm } from "./spoken-pcm";

const { deepgram } = loadVoiceConfig(process.env);
if (!deepgram) {
  console.error("DEEPGRAM_API_KEY is required. Set it in oncall-hud/.env.");
  process.exit(1);
}

const pcm = spokenPcm();
console.log(
  `Spoke "${SPOKEN_INSTRUCTION}": ${(pcm.length / 32 / 1000).toFixed(2)} s of 16 kHz PCM (${pcm.length} bytes)`,
);
const started = performance.now();
const transcript = await new DeepgramTranscriber(deepgram).transcribe(pcm, VOICE_SAMPLE_RATE);
const ms = Math.round(performance.now() - started);
console.log(`Deepgram ${deepgram.model}: ${JSON.stringify(transcript)} in ${ms} ms`);
if (!/log a warning/i.test(transcript) || !/400|four hundred/i.test(transcript)) {
  console.error("The transcript is missing 'log a warning' or '400'.");
  process.exit(1);
}
