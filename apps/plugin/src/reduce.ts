import { HOLD_TO_ACCEPT_MS, type ServerMessage, toLensGlyphs } from "@oncall-hud/protocol";
import { boardForLens } from "./lens-text";
import { advanceHold, afterServerError, holdAfterSocketLoss, type Nav, navigate } from "./navigate";
import type { Page } from "./page";
import { renderScreen } from "./screens";
import {
  type AppEvent,
  type AppState,
  type Effect,
  isInputEvent,
  isLive,
  NOT_LIVE,
  STANDBY_SHOWN_MS,
  type Step,
  serverNow,
  standbyAllClear,
} from "./state";
import {
  type CardNav,
  cardId,
  decideScreen,
  type Lens,
  lensAfterBoard,
  micOpen,
  sameStage,
  withSeen,
} from "./view";
import {
  advanceVoice,
  leaveVoice,
  voiceAfterSocketLoss,
  voiceTickIn,
  withLevel,
  withTranscript,
} from "./voice";

/** Frame time for the hold and undo bars; the hold threshold itself is scheduled exactly. */
const ANIMATION_FRAME_MS = 100;
const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HYDRATE: Effect = { type: "hydrate" };

function receive(state: AppState, raw: ServerMessage): Step {
  if (raw.type === "ERROR") {
    const focused = state.lens.focus === null ? null : cardId(state.lens.focus);
    // A refusal belongs to the card of the incident it names, and means nothing elsewhere.
    if (raw.incidentId !== undefined && raw.incidentId !== focused) {
      return { state, effects: [] };
    }
    return {
      state: { ...state, error: toLensGlyphs(raw.message), lens: afterServerError(state.lens) },
      effects: [],
    };
  }
  if (raw.type === "TRANSCRIPT") {
    return { state: { ...state, lens: withTranscript(state.lens, raw) }, effects: [] };
  }
  const board = boardForLens(raw);
  const lens = lensAfterBoard(state.lens, state.board, board);
  return {
    state: {
      ...state,
      error: errorAfterBoard(state, lens),
      board,
      lens,
      clockOffset: board.serverTime - state.now,
      restored: null,
      openedWithoutSnapshot: null,
    },
    // The raw board, so a restart restores exactly what the server sent.
    effects: [{ type: "persist", message: raw }],
  };
}

/**
 * A refusal stays until the next input or until the card it answered changes. With several
 * incidents, boards about the others arrive every few seconds and must not wipe it. A board after
 * a reconnect, or after a restored one, ends a "Not live" hint.
 */
function errorAfterBoard(state: AppState, lens: Lens): string | null {
  const before = state.lens.focus;
  const after = lens.focus;
  if (state.error === null || state.connection !== "online" || state.restored !== null) return null;
  if (before === null || after === null || before.phase === "closed" || after.phase === "closed") {
    return null;
  }
  if (cardId(before) !== cardId(after) || !sameStage(before.incident, after.incident)) return null;
  return state.error;
}

/** How long after the socket opens the plugin waits for a board before asking over HTTP. */
const HYDRATE_AFTER_OPEN_MS = 1000;

function acceptNav(lens: Lens): Extract<CardNav, { open: "accept" }> | null {
  const card = lens.focus;
  if (card === null || (card.phase !== "ready" && card.phase !== "regressed")) return null;
  return card.nav.open === "accept" ? card.nav : null;
}

function holding(lens: Lens): boolean {
  return acceptNav(lens)?.hold.kind === "holding";
}

/** Whether this input result would send a command other than SYNC, or start something that ends
 * in one: an accept hold or a voice recording. */
function startsCommand(before: Lens, nav: Nav): boolean {
  const sends = nav.effects.some(
    (e) => e.type === "send_voice" || (e.type === "send" && e.message.type !== "SYNC"),
  );
  const holdStarts = holding(nav.lens) && !holding(before);
  return sends || holdStarts || (micOpen(nav.lens) && !micOpen(before));
}

/** Applies one event that happened at `now`. Pure: time comes in as an argument. The microphone
 * follows the lens: whatever path leaves the recording state also closes it, before any send. */
export function reduce(previous: AppState, event: AppEvent, now: number): Step {
  const step = apply(previous, event, now);
  const applied = { ...step.state, lens: withSeen(step.state.lens, step.state.board) };
  // Reaching an all-clear standby, or touching it, shows its line for a few seconds.
  const shows = standbyAllClear(applied) && (!standbyAllClear(previous) || isInputEvent(event));
  const state = shows ? { ...applied, standbyShownUntil: now + STANDBY_SHOWN_MS } : applied;
  const was = micOpen(previous.lens);
  const is = micOpen(state.lens);
  if (was === is) return { state, effects: step.effects };
  const mic: Effect = { type: is ? "mic_start" : "mic_stop" };
  return { state, effects: [mic, ...step.effects] };
}

function apply(previous: AppState, event: AppEvent, now: number): Step {
  const state: AppState = { ...previous, now };
  if (isInputEvent(event)) {
    // A release that comes after the threshold, before the tick that would have caught it (a
    // busy WebView), still completes the hold.
    const held = event.type === "hold_end" ? advanceHold(state.lens, now) : null;
    const lens = held?.lens ?? state.lens;
    const nav = navigate(lens, state.board, event, now);
    const effects = [...(held?.effects ?? []), ...nav.effects];
    if (!isLive(state) && startsCommand(state.lens, { lens: nav.lens, effects })) {
      return { state: { ...state, error: NOT_LIVE }, effects: [] };
    }
    // Releasing the ring ends the press that raised the hint; only a new input answers it.
    const error = event.type === "hold_end" ? state.error : null;
    return { state: { ...state, lens: nav.lens, error }, effects };
  }
  switch (event.type) {
    case "socket_opened":
      return { state: { ...state, connection: "online", openedWithoutSnapshot: now }, effects: [] };
    case "socket_closed": {
      const voiced = voiceAfterSocketLoss(state.lens);
      const lens = holdAfterSocketLoss(voiced);
      return {
        state: {
          ...state,
          connection: "offline",
          lens,
          openedWithoutSnapshot: null,
          error: lens === voiced ? state.error : NOT_LIVE,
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
      if (state.board !== null) return { state, effects: [] };
      const board = boardForLens(event.message);
      return {
        state: {
          ...state,
          board,
          lens: lensAfterBoard(state.lens, null, board),
          restored: { savedAt: event.savedAt },
        },
        effects: [],
      };
    }
    // The simulator sends ENTER when a system overlay opens over the plugin and EXIT when it
    // closes, the opposite of what the names suggest; both are a moment to catch up, and neither
    // closes the socket.
    case "foreground_enter":
    case "foreground_exit":
      return { state, effects: [HYDRATE] };
    case "exit":
      return {
        state: { ...state, lens: leaveVoice(state.lens) },
        effects: [{ type: "disconnect" }],
      };
    case "audio_level":
      return { state: { ...state, lens: withLevel(state.lens, event.level) }, effects: [] };
    case "tick": {
      const hold = advanceHold(state.lens, now);
      const voice = advanceVoice(hold.lens, now);
      const opened = state.openedWithoutSnapshot;
      const hydrate = opened !== null && now - opened >= HYDRATE_AFTER_OPEN_MS;
      return {
        state: { ...state, lens: voice.lens, openedWithoutSnapshot: hydrate ? null : opened },
        effects: [...hold.effects, ...voice.effects, ...(hydrate ? [HYDRATE] : [])],
      };
    }
  }
}

/** How long the shell may wait before the next tick: exactly to the hold threshold, a frame while
 * a bar moves, to the HTTP fallback after a silent socket open, to the end of the standby line, to
 * the next second while a countdown shows, otherwise to the next minute. */
export function nextTickIn(state: AppState): number {
  const shown = state.standbyShownUntil - state.now;
  // The tick that takes the standby line off the lens.
  const frame =
    standbyAllClear(state) && shown > 0 ? Math.min(frameIn(state), shown) : frameIn(state);
  const opened = state.openedWithoutSnapshot;
  if (opened === null) return frame;
  return Math.min(frame, Math.max(0, opened + HYDRATE_AFTER_OPEN_MS - state.now));
}

function frameIn(state: AppState): number {
  const { lens, now } = state;
  const accept = acceptNav(lens);
  if (accept !== null && accept.hold.kind === "holding") {
    const remaining = accept.hold.since + HOLD_TO_ACCEPT_MS - now;
    return Math.max(0, Math.min(ANIMATION_FRAME_MS, remaining));
  }
  const voice = voiceTickIn(lens, now, ANIMATION_FRAME_MS);
  if (voice !== null) return voice;
  const toMinute = MINUTE_MS - (now % MINUTE_MS);
  // A saved board has no clock to count against: the server decided long ago.
  if (state.restored !== null) return toMinute;
  const server = serverNow(state);
  const card = lens.focus;
  if (card?.phase === "undo_window" && card.incident.stage.undoDeadline > server) {
    return Math.min(ANIMATION_FRAME_MS, card.incident.stage.undoDeadline - server);
  }
  // The watch countdown and the inbox's undo and watch columns change every second.
  const counting = (state.board?.incidents ?? []).some(
    (i) => i.stage.phase === "watching" || i.stage.phase === "undo_window",
  );
  if (counting) return SECOND_MS - (server % SECOND_MS);
  return toMinute;
}

export function render(state: AppState): Page {
  return renderScreen(decideScreen(state.lens, state.board), state);
}
