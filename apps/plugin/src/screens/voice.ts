import { type IncidentIn, VOICE_MAX_RECORDING_MS } from "@oncall-hud/protocol";
import type { Page } from "../page";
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
const KEY_WIDTH = 72;
const TEXT_PX = FULL_WIDTH - 12;

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

interface VoiceLines {
  headline: string;
  key: string;
  meter: string;
  closing: string;
  hint: Hint;
}

function lines(voice: Voice, now: number, prNumber: number): VoiceLines {
  switch (voice.kind) {
    case "idle":
      return {
        headline: "○ Hold the ring and say the change",
        key: "Mic",
        meter: bar(0, LEVEL_CELLS),
        closing: 'e.g. "Also log a warning before returning 400"',
        hint: quietHint("HOLD speak · RELEASE send · 2×TAP back"),
      };
    case "recording":
      return {
        headline: `● Listening… ${seconds(now - voice.since)} of ${seconds(VOICE_MAX_RECORDING_MS)}`,
        key: "Mic",
        meter: bar(voice.level * LEVEL_CELLS, LEVEL_CELLS),
        closing: "Release the ring to send it to Claude",
        hint: loudHint("RELEASE send · 2×TAP cancel"),
      };
    case "sending":
      return {
        headline: `▶ Sending ${seconds(voice.heldMs)} of audio…`,
        key: "",
        meter: "",
        closing: `Claude revises PR #${prNumber} once the words come back`,
        hint: quietHint("Waiting for the transcript · 2×TAP back"),
      };
  }
}

/** One layout for idle, recording and sending, so the 100 ms meter updates are text patches. */
export function renderVoice(state: AppState, incident: IncidentIn<"ready">, voice: Voice): Page {
  const pr = incident.diagnosis.pullRequest;
  const shown = lines(voice, state.now, pr.number);
  const fixNow = fitWidth(`Fix now: ${glassText(incident.diagnosis.proposedFixOneLiner)}`, TEXT_PX);
  return chrome(
    "voice",
    state,
    `VOICE TWEAK · PR #${pr.number} · ${incident.service}`,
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
        name: "key",
        x: LEFT,
        y: BODY_TOP + 52,
        width: KEY_WIDTH,
        lines: 1,
        content: shown.key,
        brightness: 2,
      }),
      text({
        id: 7,
        name: "meter",
        x: LEFT + KEY_WIDTH,
        y: BODY_TOP + 52,
        width: FULL_WIDTH - KEY_WIDTH,
        lines: 1,
        content: shown.meter,
        brightness: 4,
      }),
      text({
        id: 8,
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
