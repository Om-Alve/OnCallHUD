import type { ClientMessage, ServerMessage } from "@oncall-hud/protocol";

export type ConnectionStatus = "connecting" | "online" | "offline";

export type Snapshot = Extract<ServerMessage, { type: "STANDBY" | "INCIDENT_UPDATE" }>;

export type UiState = { screen: "standby" };
export type ScreenName = UiState["screen"];
export type UiOf<S extends ScreenName> = Extract<UiState, { screen: S }>;

export interface AppState {
  connection: ConnectionStatus;
  snapshot: Snapshot | null;
  now: number;
  ui: UiState;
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

export type AppEvent = InputEvent | SocketEvent | LifecycleEvent | { type: "tick"; now: number };

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "exit" }
  | { type: "hydrate" }
  | { type: "disconnect" };

export interface Step {
  state: AppState;
  effects: Effect[];
}

export function initialState(now: number): AppState {
  return { connection: "connecting", snapshot: null, now, ui: { screen: "standby" } };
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
