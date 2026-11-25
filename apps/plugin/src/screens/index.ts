import type { Page } from "../page";
import type { AppState, InputEvent, ScreenName, Step, UiOf } from "../state";
import { renderStandby, standbyInput } from "./standby";

interface Screen<S extends ScreenName> {
  render(state: AppState, ui: UiOf<S>): Page;
  input(state: AppState, ui: UiOf<S>, event: InputEvent): Step;
}

// A mapped type over every screen name, so a new UiState variant without an entry here fails to compile.
const screens: { [S in ScreenName]: Screen<S> } = {
  standby: {
    render: (state) => renderStandby(state),
    input: (state, _ui, event) => standbyInput(state, event),
  },
};

function screenFor<S extends ScreenName>(ui: UiOf<S>): Screen<S> {
  return screens[ui.screen as S];
}

export function renderScreen(state: AppState): Page {
  return screenFor(state.ui).render(state, state.ui);
}

export function screenInput(state: AppState, event: InputEvent): Step {
  return screenFor(state.ui).input(state, state.ui, event);
}
