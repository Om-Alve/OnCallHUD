import type { BoardMessage, ClientMessage, ServerMessage } from "@oncall-hud/protocol";
import { initialLens, type Lens } from "./view";

export type ConnectionStatus = "connecting" | "online" | "offline";

export interface AppState {
  connection: ConnectionStatus;
  now: number;
  /** The last BOARD, in lens glyphs; null before the first one. */
  board: BoardMessage | null;
  /** What the wearer is looking at: the card in focus, the inbox cursor, what has been seen. */
  lens: Lens;
  /** The last ERROR from the server, shown until the next board or input. */
  error: string | null;
  /** Server clock minus this device's clock, from the latest board. */
  clockOffset: number;
  /** Set while the board comes from the one saved before the last restart, with the time it was
   * saved; null once the server has sent a board in this session. */
  restored: { savedAt: number } | null;
  /** When the socket opened, while no board has arrived since; drives the HTTP fallback. */
  openedWithoutSnapshot: number | null;
  /** Until when (this device's clock) an all-clear standby shows its line; then the lens is dark. */
  standbyShownUntil: number;
}

/** This device's `now` on the server's clock, for every comparison with a server timestamp. */
export function serverNow(state: AppState): number {
  return state.now + state.clockOffset;
}

export type InputEvent =
  | { type: "tap" }
  | { type: "double_tap" }
  | { type: "scroll_up" }
  | { type: "scroll_down" }
  | { type: "hold_start" }
  | { type: "hold_end" };

export type SocketEvent =
  | { type: "socket_opened" }
  | { type: "socket_closed" }
  | { type: "socket_message"; message: ServerMessage }
  | { type: "hydrated"; message: ServerMessage }
  /** The board saved before the page last went away, read at startup. */
  | { type: "restored"; message: BoardMessage; savedAt: number };

type LifecycleEvent = { type: "foreground_enter" } | { type: "foreground_exit" } | { type: "exit" };

/** What the voice screen needs from one microphone chunk; the PCM itself stays in the shell. */
type AudioLevelEvent = { type: "audio_level"; level: number };

export type AppEvent =
  | InputEvent
  | SocketEvent
  | LifecycleEvent
  | AudioLevelEvent
  | { type: "tick" };

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "exit" }
  | { type: "hydrate" }
  | { type: "disconnect" }
  | { type: "mic_start" }
  | { type: "mic_stop" }
  /** Sends the recording the shell holds since the last mic_start as a VOICE_TWEAK. */
  | { type: "send_voice"; incidentId: string; take: number }
  /** Saves the board as it came from the server, so a restart can show it at once. */
  | { type: "persist"; message: BoardMessage };

export interface Step {
  state: AppState;
  effects: Effect[];
}

export function initialState(now: number): AppState {
  return {
    connection: "connecting",
    now,
    board: null,
    lens: initialLens,
    error: null,
    clockOffset: 0,
    restored: null,
    openedWithoutSnapshot: null,
    standbyShownUntil: 0,
  };
}

/** How long standby shows its line after it is reached or touched. */
export const STANDBY_SHOWN_MS = 5000;

/**
 * Standby with a live board, nothing open and nothing to report. The lens is then dark, but for
 * a few seconds after standby is reached or touched.
 */
export function standbyAllClear(state: AppState): boolean {
  return (
    state.lens.focus === null &&
    state.board !== null &&
    state.board.incidents.length === 0 &&
    isLive(state) &&
    state.error === null
  );
}

const INPUT_TYPES: ReadonlySet<AppEvent["type"]> = new Set([
  "tap",
  "double_tap",
  "scroll_up",
  "scroll_down",
  "hold_start",
  "hold_end",
]);

/** The hint after an input that would have sent a command while the plugin is not live. */
export const NOT_LIVE = "Not live · nothing sent";

/** Commands other than SYNC go out only on an open socket, from a board this session received;
 * a saved board may describe incidents the server has long moved on from. */
export function isLive(state: AppState): boolean {
  return state.connection === "online" && state.restored === null;
}

export function isInputEvent(event: AppEvent): event is InputEvent {
  return INPUT_TYPES.has(event.type);
}
