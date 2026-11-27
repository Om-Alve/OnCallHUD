import { VOICE_MAX_RECORDING_MS } from "@oncall-hud/protocol";
import type { IncidentIn } from "@oncall-hud/protocol/v2";
import type { Brightness, Page } from "../page";
import type { AppState } from "../state";
import { fitWidth, glassText } from "../text";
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
  text,
} from "./chrome";

export const LEVEL_CELLS = 20;
// The width of "● " and "▶ ", so the meter starts under the headline's words.
const LAMP_WIDTH = 26;
const TEXT_PX = FULL_WIDTH - 12;

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

interface VoiceLines {
  headline: string;
  meter: string;
  meterBrightness: Brightness;
  closing: string;
  hint: Hint;
}

function lines(voice: Voice, now: number, prNumber: number): VoiceLines {
  switch (voice.kind) {
    case "idle":
      return {
        headline: "○ Hold the ring and say the change",
        meter: bar(0, LEVEL_CELLS),
        meterBrightness: 2,
        closing: 'e.g. "Also log a warning before returning 400"',
        hint: quietHint("HOLD speak · RELEASE send · 2×TAP back"),
      };
    case "recording":
      return {
        headline: `● Listening… ${seconds(now - voice.since)} of ${seconds(VOICE_MAX_RECORDING_MS)}`,
        meter: bar(voice.level * LEVEL_CELLS, LEVEL_CELLS),
        meterBrightness: 4,
        closing: "Release the ring to send it to Claude",
        hint: loudHint("RELEASE send · 2×TAP cancel"),
      };
    case "sending":
      return {
        headline: `▶ Sending ${seconds(voice.heldMs)} of audio…`,
        meter: "Transcribing…",
        meterBrightness: 2,
        closing: `Then Claude revises PR #${prNumber} and re-runs the tests`,
        hint: quietHint("Waiting for the transcript · 2×TAP back"),
      };
  }
}

/** One layout for idle, recording and sending, so the 100 ms meter updates are text patches. */
export function renderVoice(state: AppState, incident: IncidentIn<"ready">, voice: Voice): Page {
  // The cockpit offers voice only with a fix, which is the proposal voice revises.
  const fix = incident.stage.fix?.proposal;
  const pr = fix?.pullRequest.number ?? 0;
  const shown = lines(voice, state.now, pr);
  const fixNow = fitWidth(`Fix now: ${glassText(fix?.summary ?? "")}`, TEXT_PX);
  return chrome(
    "voice",
    state,
    `VOICE TWEAK · PR #${pr} · ${incident.service}`,
    shown.hint,
    [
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
  );
}
