import type { ClientMessage, ServerMessage } from "@oncall-hud/protocol";
import { initialView, type View } from "./view";

export type ConnectionStatus = "connecting" | "online" | "offline";

export interface AppState {
  connection: ConnectionStatus;
  now: number;
  view: View;
  /** The last ERROR from the server, shown until the next snapshot or input. */
  error: string | null;
  /** Server clock minus this device's clock, from the latest snapshot. */
  clockOffset: number;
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
  | { type: "hydrated"; message: ServerMessage };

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
  | { type: "send_voice"; incidentId: string };

export interface Step {
  state: AppState;
  effects: Effect[];
}

export function initialState(now: number): AppState {
  return { connection: "connecting", now, view: initialView, error: null, clockOffset: 0 };
}

const INPUT_TYPES: ReadonlySet<AppEvent["type"]> = new Set([
  "tap",
  "double_tap",
  "scroll_up",
  "scroll_down",
  "hold_start",
  "hold_end",
]);

export function isInputEvent(event: AppEvent): event is InputEvent {
  return INPUT_TYPES.has(event.type);
}
