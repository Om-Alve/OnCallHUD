import { type IncidentIn, toLensGlyphs, VOICE_MAX_RECORDING_MS } from "@oncall-hud/protocol";
import type { Brightness, Page } from "../page";
import type { AppState } from "../state";
import { fitWidth, glassText, wrapBalanced } from "../text";
import type { Voice } from "../view";
import {
  BODY_TOP,
  bar,
  chrome,
  FULL_WIDTH,
  type Hint,
  LEFT,
  loudHint,
  quietHint,
  TEXT_PX,
  text,
} from "./chrome";

const LEVEL_CELLS = 20;
// The width of "● " and "▶ ", so the meter starts under the headline's words.
const LAMP_WIDTH = 26;

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/** Idle, recording and transcribing: the words are not here yet. */
type Capture = Exclude<Voice, { kind: "review" | "sending" }>;

interface CaptureLines {
  headline: string;
  meter: string;
  meterBrightness: Brightness;
  closing: string;
  hint: Hint;
}

function captureLines(voice: Capture, now: number): CaptureLines {
  switch (voice.kind) {
    case "idle":
      return {
        headline: "○ Hold the ring and say the change",
        meter: bar(0, LEVEL_CELLS),
        meterBrightness: 2,
        closing: 'e.g. "Also log a warning before returning 400"',
        hint: quietHint("HOLD speak · RELEASE review · 2×TAP back"),
      };
    case "recording":
      return {
        headline: `● Listening… ${seconds(now - voice.since)} of ${seconds(VOICE_MAX_RECORDING_MS)}`,
        meter: bar(voice.level * LEVEL_CELLS, LEVEL_CELLS),
        meterBrightness: 4,
        closing: "Release the ring to read back what was heard",
        hint: loudHint("RELEASE review · 2×TAP cancel"),
      };
    case "transcribing":
      return {
        headline: `▶ Sending ${seconds(voice.heldMs)} of audio…`,
        meter: "Transcribing…",
        meterBrightness: 2,
        closing: "Nothing goes to Claude until you confirm the words",
        hint: quietHint("Waiting for the transcript · 2×TAP cancel"),
      };
  }
}

/** One layout for idle, recording and transcribing, so the 100 ms meter updates are text patches. */
function captureBody(voice: Capture, now: number, fixNow: string) {
  const shown = captureLines(voice, now);
  return {
    hint: shown.hint,
    body: [
      text({
        id: 5,
        name: "headline",
        x: LEFT,
        y: BODY_TOP + 8,
        width: FULL_WIDTH,
        lines: 1,
        content: shown.headline,
        brightness: 4,
      }),
      text({
        id: 6,
        name: "meter",
        x: LEFT + LAMP_WIDTH,
        y: BODY_TOP + 48,
        width: FULL_WIDTH - LAMP_WIDTH,
        lines: 1,
        content: shown.meter,
        brightness: shown.meterBrightness,
      }),
      text({
        id: 7,
        name: "detail",
        x: LEFT,
        y: BODY_TOP + 104,
        width: FULL_WIDTH,
        lines: 2,
        content: [fitWidth(shown.closing, TEXT_PX), fixNow].join("\n"),
        brightness: 2,
      }),
    ],
  };
}

/** The words as heard, in full where they fit: the wearer confirms what they can read. */
const TRANSCRIPT_LINES = 5;

/** Review and sending: the transcript takes the body, so a long sentence is not cut. */
function wordsBody(voice: Extract<Voice, { kind: "review" | "sending" }>, pr: number) {
  const review = voice.kind === "review";
  const heard = `"${toLensGlyphs(voice.transcript)}"`;
  return {
    hint: review
      ? loudHint("TAP send · HOLD redo · 2×TAP cancel")
      : quietHint(`Claude revises PR #${pr} next · 2×TAP back`),
    body: [
      text({
        id: 5,
        name: "headline",
        x: LEFT,
        y: BODY_TOP + 8,
        width: FULL_WIDTH,
        lines: 1,
        content: review ? "■ Heard · send this to Claude?" : "▶ Sending to Claude…",
        brightness: 4,
      }),
      text({
        id: 6,
        name: "transcript",
        x: LEFT + LAMP_WIDTH,
        y: BODY_TOP + 44,
        width: FULL_WIDTH - LAMP_WIDTH,
        lines: TRANSCRIPT_LINES,
        content: wrapBalanced(heard, TEXT_PX - LAMP_WIDTH, TRANSCRIPT_LINES).join("\n"),
        brightness: review ? 4 : 2,
      }),
    ],
  };
}

export function renderVoice(state: AppState, incident: IncidentIn<"ready">, voice: Voice): Page {
  // The cockpit offers voice only with a fix, which is the proposal voice revises.
  const fix = incident.stage.fix?.proposal;
  const pr = fix?.pullRequest.number ?? 0;
  const shown =
    voice.kind === "review" || voice.kind === "sending"
      ? wordsBody(voice, pr)
      : captureBody(
          voice,
          state.now,
          fitWidth(`Fix now: ${glassText(fix?.summary ?? "")}`, TEXT_PX),
        );
  const title = `VOICE TWEAK · PR #${pr} · ${incident.service}`;
  return chrome("voice", state, title, shown.hint, shown.body);
}
