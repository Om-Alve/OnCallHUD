import { HOLD_TO_ACCEPT_MS, type ServerMessage } from "@oncall-hud/protocol";
import { messageForLens } from "./lens-text";
import { advanceHold, afterServerError, navigate } from "./navigate";
import type { Page } from "./page";
import { renderScreen } from "./screens";
import {
  type AppEvent,
  type AppState,
  type Effect,
  isInputEvent,
  type Step,
  serverNow,
} from "./state";
import { decideScreen, micOpen, type View, viewFor } from "./view";
import { advanceVoice, toCockpit, voiceAfterSocketLoss, voiceTickIn, withLevel } from "./voice";

function leaveVoice(view: View): View {
  return view.phase === "ready" && view.nav.open === "voice" ? toCockpit(view) : view;
}

/** Frame time for the hold and undo bars; the hold threshold itself is scheduled exactly. */
export const ANIMATION_FRAME_MS = 100;
const MINUTE_MS = 60_000;

function receive(state: AppState, raw: ServerMessage): AppState {
  const message = messageForLens(raw);
  if (message.type === "ERROR") {
    return { ...state, error: message.message, view: afterServerError(state.view) };
  }
  return {
    ...state,
    error: null,
    view: viewFor(state.view, message),
    clockOffset: message.serverTime - state.now,
  };
}

/** Applies one event that happened at `now`. Pure: time comes in as an argument. The microphone
 * follows the view: whatever path leaves the recording state also closes it, before any send. */
export function reduce(previous: AppState, event: AppEvent, now: number): Step {
  const step = apply(previous, event, now);
  const was = micOpen(previous.view);
  const is = micOpen(step.state.view);
  if (was === is) return step;
  const mic: Effect = { type: is ? "mic_start" : "mic_stop" };
  return { state: step.state, effects: [mic, ...step.effects] };
}

function apply(previous: AppState, event: AppEvent, now: number): Step {
  const state: AppState = { ...previous, now };
  if (isInputEvent(event)) {
    const nav = navigate(state.view, event, now);
    return { state: { ...state, view: nav.view, error: null }, effects: nav.effects };
  }
  switch (event.type) {
    case "socket_opened":
      return { state: { ...state, connection: "online" }, effects: [] };
    case "socket_closed":
      return {
        state: { ...state, connection: "offline", view: voiceAfterSocketLoss(state.view) },
        effects: [],
      };
    case "socket_message":
      return { state: { ...receive(state, event.message), connection: "online" }, effects: [] };
    case "hydrated":
      return { state: receive(state, event.message), effects: [] };
    case "foreground_enter":
      return { state, effects: [{ type: "hydrate" }] };
    case "foreground_exit":
      return { state, effects: [] };
    case "exit":
      return {
        state: { ...state, view: leaveVoice(state.view) },
        effects: [{ type: "disconnect" }],
      };
    case "audio_level":
      return { state: { ...state, view: withLevel(state.view, event.level) }, effects: [] };
    case "tick": {
      const hold = advanceHold(state.view, now);
      const voice = advanceVoice(hold.view, now);
      return {
        state: { ...state, view: voice.view },
        effects: [...hold.effects, ...voice.effects],
      };
    }
  }
}

/** How long the shell may wait before the next tick: exactly to the hold threshold, a frame while
 * a bar moves, otherwise to the next minute for the clock. */
export function nextTickIn(state: AppState): number {
  const { view, now } = state;
  if (view.phase === "ready" && view.nav.open === "accept" && view.nav.hold.kind === "holding") {
    const remaining = view.nav.hold.since + HOLD_TO_ACCEPT_MS - now;
    return Math.max(0, Math.min(ANIMATION_FRAME_MS, remaining));
  }
  const voice = voiceTickIn(view, now, ANIMATION_FRAME_MS);
  if (voice !== null) return voice;
  const server = serverNow(state);
  if (view.phase === "undo_window" && view.incident.undoDeadline > server) {
    return Math.min(ANIMATION_FRAME_MS, view.incident.undoDeadline - server);
  }
  return MINUTE_MS - (now % MINUTE_MS);
}

export function render(state: AppState): Page {
  return renderScreen(decideScreen(state.view), state);
}
