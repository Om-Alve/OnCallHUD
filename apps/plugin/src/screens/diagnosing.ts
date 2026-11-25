import type { IncidentIn, ProgressStep } from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Page } from "../page";
import type { AppState } from "../state";
import { fitWidth, glassText } from "../text";
import { BODY_TOP, chrome, LEFT, quietHint, RIGHT, text } from "./chrome";
import { currentRate } from "./cockpit";

export const DIAGNOSIS_ROWS = 5;
const MARK_WIDTH = 30;

const MARK: Record<ProgressStep["status"], string> = {
  done: "√",
  running: "▶",
  failed: "×",
};

export function renderDiagnosing(state: AppState, incident: IncidentIn<"triaging">): Page {
  // The newest steps matter most; older ones scroll off the top.
  const steps = incident.steps.slice(-DIAGNOSIS_ROWS);
  const labelX = LEFT + MARK_WIDTH;
  const waiting = steps.length === 0;
  const rate = currentRate(incident.errorRateSeries);
  return chrome(
    "diagnosing",
    state,
    `[${incident.severity}] SENTRY ALERT · ${incident.service}`,
    quietHint("Claude is on it · nothing to do yet"),
    [
      text({
        id: 5,
        name: "marks",
        x: LEFT,
        y: BODY_TOP + 4,
        width: MARK_WIDTH,
        lines: DIAGNOSIS_ROWS,
        content: waiting ? "▶" : steps.map((s) => MARK[s.status]).join("\n"),
        brightness: 4,
      }),
      text({
        id: 6,
        name: "steps",
        x: labelX,
        y: BODY_TOP + 4,
        width: RIGHT - labelX,
        lines: DIAGNOSIS_ROWS,
        content: waiting
          ? "Starting the Claude agent…"
          : steps.map((s) => fitWidth(glassText(s.label), RIGHT - labelX - 12)).join("\n"),
        brightness: 4,
      }),
      text({
        id: 7,
        name: "meta",
        x: LEFT,
        y: 204,
        width: RIGHT - LEFT,
        lines: 1,
        content: [incident.incidentId, `opened ${formatClock(incident.openedAt)}`, rate]
          .filter((part) => part !== null)
          .join(" · "),
        brightness: 2,
      }),
    ],
  );
}
