import type { Page } from "../page";
import type { AppState } from "../state";
import type { Screen, ScreenId } from "../view";
import { renderCockpit } from "./cockpit";
import { renderDiagnosing } from "./diagnosing";
import {
  renderEscalated,
  renderFailed,
  renderMerging,
  renderResolved,
  renderRevising,
  renderUndo,
} from "./outcome";
import { renderAcceptConfirm, renderPrDetail, renderRejectConfirm, renderRunbook } from "./ready";
import { renderStandby } from "./standby";
import { renderVoice } from "./voice";

type Renderers = { [I in ScreenId]: (state: AppState, screen: Extract<Screen, { id: I }>) => Page };

// A mapped type over every screen id, so a screen without a renderer fails to compile.
const renderers: Renderers = {
  standby: (state, s) => renderStandby(state, s.standby),
  diagnosing: (state, s) => renderDiagnosing(state, s.incident),
  cockpit: (state, s) => renderCockpit(state, s.incident, s.menu, s.cursor, s.hint),
  voice: (state, s) => renderVoice(state, s.incident, s.voice),
  accept_confirm: (state, s) => renderAcceptConfirm(state, s.incident, s.hold),
  reject_confirm: (state, s) => renderRejectConfirm(state, s.incident, s.sent),
  runbook: (state, s) => renderRunbook(state, s.runbook, s.step),
  pr_detail: (state, s) => renderPrDetail(state, s.incident, s.detail, s.line),
  revising: (state, s) => renderRevising(state, s.incident),
  undo: (state, s) => renderUndo(state, s.incident, s.undoSent),
  merging: (state, s) => renderMerging(state, s.incident),
  resolved: (state, s) => renderResolved(state, s.incident),
  escalated: (state, s) => renderEscalated(state, s.incident),
  failed: (state, s) => renderFailed(state, s.incident),
};

export function renderScreen(screen: Screen, state: AppState): Page {
  // TypeScript cannot correlate the id with its renderer through the index, so it is widened.
  const render = renderers[screen.id] as (state: AppState, screen: Screen) => Page;
  return render(state, screen);
}
