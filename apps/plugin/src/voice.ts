import { VOICE_MAX_RECORDING_MS } from "@oncall-hud/protocol";
import type { Effect, InputEvent } from "./state";
import type { ReadyNav, View, ViewOf, Voice } from "./view";

/** A release sooner than this is a slip of the finger, not speech. */
export const VOICE_MIN_MS = 400;
/** How long the lens waits for the tweaking snapshot or an ERROR after sending. */
export const VOICE_ANSWER_TIMEOUT_MS = 8000;

export const VOICE_HINTS = {
  slip: "Too short · hold the ring while you speak",
  cancelled: "Voice tweak cancelled · nothing sent",
  noAnswer: "No answer from the server · hold and speak again",
  lostWhileRecording: "Connection lost · nothing sent",
  lostWhileSending: "Connection lost · hold and speak again",
} as const;

export interface VoiceNav {
  view: View;
  effects: Effect[];
}

type ReadyView = ViewOf<"ready">;

function withVoice(view: ReadyView, voice: Voice): View {
  return { ...view, nav: { open: "voice", cursor: view.nav.cursor, voice } };
}

/** The cockpit, optionally with a hint about how the voice screen ended. */
export function toCockpit(view: ReadyView, hint?: string): View {
  const nav: ReadyNav =
    hint === undefined
      ? { open: "cockpit", cursor: view.nav.cursor }
      : { open: "cockpit", cursor: view.nav.cursor, hint };
  return { ...view, nav };
}

export function startRecording(view: ReadyView, now: number): View {
  return withVoice(view, { kind: "recording", since: now, level: 0 });
}

/** Ends a recording: too short is a slip and sends nothing, otherwise the audio goes out once. */
function finish(view: ReadyView, since: number, now: number): VoiceNav {
  const heldMs = now - since;
  if (heldMs < VOICE_MIN_MS) return { view: toCockpit(view, VOICE_HINTS.slip), effects: [] };
  return {
    view: withVoice(view, { kind: "sending", since: now, heldMs }),
    effects: [{ type: "send_voice", incidentId: view.incident.incidentId }],
  };
}

export function voiceInput(
  view: ReadyView,
  voice: Voice,
  event: InputEvent,
  now: number,
): VoiceNav {
  const stay = { view, effects: [] };
  switch (voice.kind) {
    case "idle":
      if (event.type === "hold_start") return { view: startRecording(view, now), effects: [] };
      if (event.type === "double_tap") return { view: toCockpit(view), effects: [] };
      return stay;
    case "recording":
      if (event.type === "hold_end" || event.type === "tap") return finish(view, voice.since, now);
      if (event.type === "double_tap") {
        return { view: toCockpit(view, VOICE_HINTS.cancelled), effects: [] };
      }
      return stay;
    case "sending":
      if (event.type === "double_tap") return { view: toCockpit(view), effects: [] };
      return stay;
  }
}

/** Time-driven voice changes: the automatic stop at the recording limit and the answer timeout. */
export function advanceVoice(view: View, now: number): VoiceNav {
  const stay = { view, effects: [] };
  if (view.phase !== "ready" || view.nav.open !== "voice") return stay;
  const { voice } = view.nav;
  if (voice.kind === "recording" && now - voice.since >= VOICE_MAX_RECORDING_MS) {
    return finish(view, voice.since, now);
  }
  if (voice.kind === "sending" && now - voice.since >= VOICE_ANSWER_TIMEOUT_MS) {
    return { view: toCockpit(view, VOICE_HINTS.noAnswer), effects: [] };
  }
  return stay;
}

/** Ms until the next voice deadline, or null when the voice screen has none. */
export function voiceTickIn(view: View, now: number, frameMs: number): number | null {
  if (view.phase !== "ready" || view.nav.open !== "voice") return null;
  const { voice } = view.nav;
  if (voice.kind === "recording") {
    return Math.max(0, Math.min(frameMs, voice.since + VOICE_MAX_RECORDING_MS - now));
  }
  if (voice.kind === "sending") return Math.max(0, voice.since + VOICE_ANSWER_TIMEOUT_MS - now);
  return null;
}

/** The voice screen after the socket dropped: recording stops unsent, a pending send is given up. */
export function voiceAfterSocketLoss(view: View): View {
  if (view.phase !== "ready" || view.nav.open !== "voice") return view;
  switch (view.nav.voice.kind) {
    case "idle":
      return view;
    case "recording":
      return toCockpit(view, VOICE_HINTS.lostWhileRecording);
    case "sending":
      return toCockpit(view, VOICE_HINTS.lostWhileSending);
  }
}

export function withLevel(view: View, level: number): View {
  if (view.phase !== "ready" || view.nav.open !== "voice") return view;
  const { voice } = view.nav;
  if (voice.kind !== "recording") return view;
  return withVoice(view, { ...voice, level });
}
