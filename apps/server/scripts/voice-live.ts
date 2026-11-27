// The voice-to-PR check without the lens: waits for an incident on <server-url> with a tested fix,
// sends the stt-smoke sentence as a VOICE_TWEAK, confirms the transcript that comes back as the
// lens does on a tap, and reports what the server heard and did.
// Usage: pnpm --filter @oncall-hud/server voice:live http://localhost:8787
import {
  type FixSlot,
  hudSocketProtocols,
  type Incident,
  parseServerMessage,
  type ServerMessage,
  type TestRun,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { WebSocket } from "ws";
import { pairReplacing } from "../src/owner-client";
import { ownerTarget } from "./owner-env";
import { SPOKEN_INSTRUCTION, spokenPcm } from "./spoken-pcm";

const WAIT_FOR_READY_MS = 180_000;
const WAIT_FOR_TWEAK_MS = 240_000;

const serverUrl = process.argv[2];
if (!serverUrl) {
  console.error("Usage: voice:live <server-url>, e.g. http://localhost:8787");
  process.exit(1);
}
// The script pairs itself as the device "voice:live", replacing the one its last run paired.
const { ownerSecret } = ownerTarget(serverUrl);
const { token: hudToken } = await pairReplacing(serverUrl, ownerSecret, "voice:live");
const socketUrl = new URL("/ws/hud", serverUrl);
socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";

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

/** The fix of one incident on a BOARD frame, when it is ready and its fix has this status. */
const fixIn =
  <S extends FixSlot["status"]>(status: S, incidentId?: string) =>
  (
    frame: ServerMessage,
  ): { incident: Incident; fix: Extract<FixSlot, { status: S }>; notice?: string } | undefined => {
    if (frame.type !== "BOARD") return undefined;
    for (const incident of frame.incidents) {
      if (incidentId !== undefined && incident.incidentId !== incidentId) continue;
      const stage = incident.stage;
      if (stage.phase === "ready" && stage.fix?.status === status) {
        const fix = stage.fix as Extract<FixSlot, { status: S }>;
        return { incident, fix, ...(stage.notice === undefined ? {} : { notice: stage.notice }) };
      }
    }
    return undefined;
  };

function tests(run: TestRun): string {
  return run.kind === "counted" ? `${run.passed}/${run.total}` : `${run.command} passed`;
}

try {
  const pcm = spokenPcm();
  console.log(`Connected to ${socketUrl}; waiting for an incident with a tested fix…`);
  const ready = await next("a tested fix", 0, WAIT_FOR_READY_MS, fixIn("tested"));
  const incidentId = ready.value.incident.incidentId;
  const before = ready.value.fix.proposal;
  console.log(
    `${incidentId} is ready: "${before.summary}" · tests ${tests(before.tests)} · ${before.pullRequest.url}`,
  );

  const sentAt = performance.now();
  socket.send(
    JSON.stringify({
      type: "VOICE_TWEAK",
      incidentId,
      take: 1,
      sampleRate: VOICE_SAMPLE_RATE,
      pcmBase64: Buffer.from(pcm).toString("base64"),
    }),
  );
  console.log(`Sent ${(pcm.length / 32 / 1000).toFixed(2)} s of speech: "${SPOKEN_INSTRUCTION}"`);

  const refused = (frame: ServerMessage): void => {
    if (frame.type === "ERROR")
      throw new Error(`The server answered ${frame.code}: ${frame.message}`);
  };
  const transcript = await next("the transcript", ready.index, 30_000, (frame) => {
    refused(frame);
    return frame.type === "TRANSCRIPT" ? frame.transcript : undefined;
  });
  const transcriptS = ((performance.now() - sentAt) / 1000).toFixed(1);
  console.log(`Transcript to confirm (${transcriptS} s): "${transcript.value}"`);
  socket.send(
    JSON.stringify({
      type: "TWEAK_TEXT",
      incidentId,
      instruction: transcript.value,
      via: "voice",
    }),
  );

  const heard = await next("the revising fix", transcript.index, 30_000, (frame) => {
    refused(frame);
    return fixIn("revising", incidentId)(frame);
  });
  const heardS = ((performance.now() - sentAt) / 1000).toFixed(1);
  console.log(`Instruction on the revising fix (${heardS} s): "${heard.value.fix.instruction}"`);

  const done = await next(
    "the fix after the revision",
    heard.index,
    WAIT_FOR_TWEAK_MS,
    fixIn("tested", incidentId),
  );
  const seconds = ((performance.now() - sentAt) / 1000).toFixed(1);
  const after = done.value.fix.proposal;
  if (done.value.notice !== undefined) {
    throw new Error(`The tweak failed after ${seconds} s: ${done.value.notice}`);
  }
  console.log(`New fix line (${after.summary.length} chars): "${after.summary}"`);
  console.log(`Tests: ${tests(after.tests)}`);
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
