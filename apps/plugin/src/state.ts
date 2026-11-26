import type { ClientMessage, ServerMessage } from "@oncall-hud/protocol";
import { initialView, type Snapshot, type View } from "./view";

export type ConnectionStatus = "connecting" | "online" | "offline";

export interface AppState {
  connection: ConnectionStatus;
  now: number;
  view: View;
  /** The last ERROR from the server, shown until the next snapshot or input. */
  error: string | null;
  /** Server clock minus this device's clock, from the latest snapshot. */
  clockOffset: number;
  /** Set while the view comes from the snapshot saved before the last restart, with the time it
   * was saved; null once the server has sent a snapshot in this session. */
  restored: { savedAt: number } | null;
  /** When the socket opened, while no snapshot has arrived since; drives the HTTP fallback. */
  openedWithoutSnapshot: number | null;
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
  /** The snapshot saved before the page last went away, read at startup. */
  | { type: "restored"; message: Snapshot; savedAt: number };

export type LifecycleEvent =
  | { type: "foreground_enter" }
  | { type: "foreground_exit" }
  | { type: "exit" };

/** What the voice screen needs from one microphone chunk; the PCM itself stays in the shell. */
export type AudioLevelEvent = { type: "audio_level"; level: number };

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
  | { type: "send_voice"; incidentId: string }
  /** Saves the snapshot as it came from the server, so a restart can show it at once. */
  | { type: "persist"; message: Snapshot };

export interface Step {
  state: AppState;
  effects: Effect[];
}

export function initialState(now: number): AppState {
  return {
    connection: "connecting",
    now,
    view: initialView,
    error: null,
    clockOffset: 0,
    restored: null,
    openedWithoutSnapshot: null,
  };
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

/** Commands other than SYNC go out only on an open socket, from a snapshot this session received;
 * a saved snapshot may describe an incident the server has long moved on from. */
export function isLive(state: AppState): boolean {
  return state.connection === "online" && state.restored === null;
}

export function isInputEvent(event: AppEvent): event is InputEvent {
  return INPUT_TYPES.has(event.type);
}
