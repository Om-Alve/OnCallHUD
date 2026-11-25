import type { ServerMessage } from "@oncall-hud/protocol";
import type { Page } from "./page";
import { renderScreen, screenInput } from "./screens";
import { type AppEvent, type AppState, isInputEvent, type Step } from "./state";

function withSnapshot(state: AppState, message: ServerMessage): AppState {
  return message.type === "ERROR" ? state : { ...state, snapshot: message };
}

export function reduce(state: AppState, event: AppEvent): Step {
  if (isInputEvent(event)) return screenInput(state, event);
  switch (event.type) {
    case "socket_opened":
      return { state: { ...state, connection: "online" }, effects: [] };
    case "socket_closed":
      return { state: { ...state, connection: "offline" }, effects: [] };
    case "socket_message":
      return {
        state: { ...withSnapshot(state, event.message), connection: "online" },
        effects: [],
      };
    case "hydrated":
      return { state: withSnapshot(state, event.message), effects: [] };
    case "foreground_enter":
      return { state, effects: [{ type: "hydrate" }] };
    case "foreground_exit":
      return { state, effects: [] };
    case "exit":
      return { state, effects: [{ type: "disconnect" }] };
    case "tick":
      return { state: { ...state, now: event.now }, effects: [] };
  }
}

export function render(state: AppState): Page {
  return renderScreen(state);
}
