// The voice-to-PR check without the lens: waits for the active incident on <server-url> to be ready,
// sends the stt-smoke sentence as a VOICE_TWEAK, and reports what the server heard and did.
// Usage: pnpm --filter @oncall-hud/server voice:live http://localhost:8787
import {
  hudSocketProtocols,
  type IncidentIn,
  parseServerMessage,
  type ServerMessage,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { WebSocket } from "ws";
import { ENV_FILE, readEnvValue } from "./env-file";
import { SPOKEN_INSTRUCTION, spokenPcm } from "./spoken-pcm";

const WAIT_FOR_READY_MS = 180_000;
const WAIT_FOR_TWEAK_MS = 240_000;

const serverUrl = process.argv[2];
if (!serverUrl) {
  console.error("Usage: voice:live <server-url>, e.g. http://localhost:8787");
  process.exit(1);
}
// Only HUD_TOKEN is read from .env, so no other credential enters this process.
const hudToken = process.env.HUD_TOKEN || readEnvValue(ENV_FILE, "HUD_TOKEN");
if (!hudToken) {
  console.error("voice:live needs HUD_TOKEN, from the environment or oncall-hud/.env.");
  process.exit(1);
}
const socketUrl = new URL("/ws/hud", serverUrl);
socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";

type Update = Extract<ServerMessage, { type: "INCIDENT_UPDATE" }>;

const frames: ServerMessage[] = [];
let wake: (() => void) | null = null;
const socket = new WebSocket(socketUrl, hudSocketProtocols(hudToken));
socket.on("message", (data) => {
  const parsed = parseServerMessage(JSON.parse(String(data)));
  if (!parsed.ok) {
    console.error(`Dropped a frame that is not a ServerMessage: ${parsed.error}`);
    return;
  }
  frames.push(parsed.message);
  wake?.();
});
socket.on("close", () => {
  console.error("The server closed the socket.");
  process.exit(1);
});
await new Promise<void>((resolve, reject) => {
  socket.once("open", () => resolve());
  socket.once("error", reject);
});

/** Waits for a frame after index `from` that `match` returns a value for. */
async function next<T>(
  what: string,
  from: number,
  timeoutMs: number,
  match: (frame: ServerMessage) => T | undefined,
): Promise<{ value: T; index: number }> {
  const deadline = Date.now() + timeoutMs;
  let seen = from;
  for (;;) {
    for (; seen < frames.length; seen++) {
      const value = match(frames[seen] as ServerMessage);
      if (value !== undefined) return { value, index: seen + 1 };
    }
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`Timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, left);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

const inPhase =
  <P extends Update["incident"]["phase"]>(phase: P) =>
  (frame: ServerMessage): IncidentIn<P> | undefined =>
    frame.type === "INCIDENT_UPDATE" && frame.incident.phase === phase
      ? (frame.incident as IncidentIn<P>)
      : undefined;

try {
  const pcm = spokenPcm();
  console.log(`Connected to ${socketUrl}; waiting for the active incident to be ready…`);
  const ready = await next("a ready incident", 0, WAIT_FOR_READY_MS, inPhase("ready"));
  const before = ready.value.diagnosis;
  console.log(
    `${ready.value.incidentId} is ready: "${before.proposedFixOneLiner}" · tests ${before.pullRequest.testsPassed}/${before.pullRequest.testsTotal} · ${before.pullRequest.url}`,
  );

  const sentAt = performance.now();
  socket.send(
    JSON.stringify({
      type: "VOICE_TWEAK",
      incidentId: ready.value.incidentId,
      sampleRate: VOICE_SAMPLE_RATE,
      pcmBase64: Buffer.from(pcm).toString("base64"),
    }),
  );
  console.log(`Sent ${(pcm.length / 32 / 1000).toFixed(2)} s of speech: "${SPOKEN_INSTRUCTION}"`);

  const heard = await next("the tweaking snapshot", ready.index, 30_000, (frame) => {
    if (frame.type === "ERROR")
      throw new Error(`The server answered ${frame.code}: ${frame.message}`);
    return inPhase("tweaking")(frame);
  });
  const heardS = ((performance.now() - sentAt) / 1000).toFixed(1);
  console.log(`Instruction on the tweaking snapshot (${heardS} s): "${heard.value.instruction}"`);

  const done = await next(
    "ready after the tweak",
    heard.index,
    WAIT_FOR_TWEAK_MS,
    inPhase("ready"),
  );
  const seconds = ((performance.now() - sentAt) / 1000).toFixed(1);
  const after = done.value.diagnosis;
  if (done.value.notice !== undefined) {
    throw new Error(`The tweak failed after ${seconds} s: ${done.value.notice}`);
  }
  console.log(
    `New fix line (${after.proposedFixOneLiner.length} chars): "${after.proposedFixOneLiner}"`,
  );
  console.log(`Tests: ${after.pullRequest.testsPassed}/${after.pullRequest.testsTotal}`);
  console.log(`PR: ${after.pullRequest.url}`);
  console.log(`Send to ready: ${seconds} s`);
  socket.removeAllListeners("close");
  socket.close();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  socket.removeAllListeners("close");
  socket.close();
  process.exitCode = 1;
}
