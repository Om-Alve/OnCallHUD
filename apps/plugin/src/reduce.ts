import { HOLD_TO_ACCEPT_MS, type ServerMessage } from "@oncall-hud/protocol";
import { messageForLens } from "./lens-text";
import { advanceHold, afterServerError, type Nav, navigate } from "./navigate";
import type { Page } from "./page";
import { renderScreen } from "./screens";
import {
  type AppEvent,
  type AppState,
  type Effect,
  isInputEvent,
  isLive,
  NOT_LIVE,
  type Step,
  serverNow,
} from "./state";
import { decideScreen, micOpen, type Snapshot, type View, viewFor } from "./view";
import { advanceVoice, toCockpit, voiceAfterSocketLoss, voiceTickIn, withLevel } from "./voice";

function leaveVoice(view: View): View {
  return view.phase === "ready" && view.nav.open === "voice" ? toCockpit(view) : view;
}

/** Frame time for the hold and undo bars; the hold threshold itself is scheduled exactly. */
export const ANIMATION_FRAME_MS = 100;
const MINUTE_MS = 60_000;

function receive(state: AppState, raw: ServerMessage): Step {
  const message = messageForLens(raw);
  if (message.type === "ERROR") {
    return {
      state: { ...state, error: message.message, view: afterServerError(state.view) },
      effects: [],
    };
  }
  return {
    state: {
      ...state,
      error: null,
      view: viewFor(state.view, message),
      clockOffset: message.serverTime - state.now,
      restored: null,
      openedWithoutSnapshot: null,
    },
    // The raw message, so a restart restores exactly what the server sent.
    effects: [{ type: "persist", message: raw as Snapshot }],
  };
}

/** How long after the socket opens the plugin waits for a snapshot before asking over HTTP. */
export const HYDRATE_AFTER_OPEN_MS = 1000;

/** Whether this input result would send a command other than SYNC, or start something that ends
 * in one: an accept hold or a voice recording. */
function startsCommand(before: View, nav: Nav): boolean {
  const sends = nav.effects.some(
    (e) => e.type === "send_voice" || (e.type === "send" && e.message.type !== "SYNC"),
  );
  const holdStarts =
    nav.view.phase === "ready" &&
    nav.view.nav.open === "accept" &&
    nav.view.nav.hold.kind === "holding" &&
    !(
      before.phase === "ready" &&
      before.nav.open === "accept" &&
      before.nav.hold.kind === "holding"
    );
  return sends || holdStarts || (micOpen(nav.view) && !micOpen(before));
}

/** A hold in progress when the socket drops is cancelled: its ACCEPT_FIX could not go out. */
function holdAfterSocketLoss(view: View): View {
  if (view.phase !== "ready" || view.nav.open !== "accept" || view.nav.hold.kind !== "holding") {
    return view;
  }
  return { ...view, nav: { ...view.nav, hold: { kind: "idle" } } };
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
    if (!isLive(state) && startsCommand(state.view, nav)) {
      return { state: { ...state, error: NOT_LIVE }, effects: [] };
    }
    // Releasing the ring ends the press that raised the hint; only a new input answers it.
    const error = event.type === "hold_end" ? state.error : null;
    return { state: { ...state, view: nav.view, error }, effects: nav.effects };
  }
  switch (event.type) {
    case "socket_opened":
      return { state: { ...state, connection: "online", openedWithoutSnapshot: now }, effects: [] };
    case "socket_closed": {
      const voiced = voiceAfterSocketLoss(state.view);
      const view = holdAfterSocketLoss(voiced);
      return {
        state: {
          ...state,
          connection: "offline",
          view,
          openedWithoutSnapshot: null,
          error: view === voiced ? state.error : NOT_LIVE,
        },
        effects: [],
      };
    }
    case "socket_message": {
      const step = receive(state, event.message);
      return { state: { ...step.state, connection: "online" }, effects: step.effects };
    }
    case "hydrated":
      return receive(state, event.message);
    case "restored": {
      // Only into an empty lens: anything the server already sent this session is newer.
      if (state.view.phase !== "standby" || state.view.standby !== null)
        return { state, effects: [] };
      const view = viewFor(state.view, messageForLens(event.message) as Snapshot);
      return { state: { ...state, view, restored: { savedAt: event.savedAt } }, effects: [] };
    }
    // The simulator sends ENTER when a system overlay opens over the plugin and EXIT when it
    // closes, the opposite of what the names suggest; both are a moment to catch up, and neither
    // closes the socket.
    case "foreground_enter":
    case "foreground_exit":
      return { state, effects: [{ type: "hydrate" }] };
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
      const opened = state.openedWithoutSnapshot;
      const hydrate = opened !== null && now - opened >= HYDRATE_AFTER_OPEN_MS;
      return {
        state: { ...state, view: voice.view, openedWithoutSnapshot: hydrate ? null : opened },
        effects: [...hold.effects, ...voice.effects, ...(hydrate ? [HYDRATE] : [])],
      };
    }
  }
}

const HYDRATE: Effect = { type: "hydrate" };

/** How long the shell may wait before the next tick: exactly to the hold threshold, a frame while
 * a bar moves, to the HTTP fallback after a silent socket open, otherwise to the next minute. */
export function nextTickIn(state: AppState): number {
  const frame = frameIn(state);
  const opened = state.openedWithoutSnapshot;
  if (opened === null) return frame;
  return Math.min(frame, Math.max(0, opened + HYDRATE_AFTER_OPEN_MS - state.now));
}

function frameIn(state: AppState): number {
  const { view, now } = state;
  if (view.phase === "ready" && view.nav.open === "accept" && view.nav.hold.kind === "holding") {
    const remaining = view.nav.hold.since + HOLD_TO_ACCEPT_MS - now;
    return Math.max(0, Math.min(ANIMATION_FRAME_MS, remaining));
  }
  const voice = voiceTickIn(view, now, ANIMATION_FRAME_MS);
  if (voice !== null) return voice;
  const server = serverNow(state);
  // A saved undo window has no clock to count against: the server decided long ago.
  if (
    view.phase === "undo_window" &&
    state.restored === null &&
    view.incident.undoDeadline > server
  ) {
    return Math.min(ANIMATION_FRAME_MS, view.incident.undoDeadline - server);
  }
  return MINUTE_MS - (now % MINUTE_MS);
}

export function render(state: AppState): Page {
  return renderScreen(decideScreen(state.view), state);
}
