import type { BoardMessage, Incident, IncidentIn } from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Page } from "../page";
import type { AppState } from "../state";
import { fitWidth, glassText } from "../text";
import type { ScreenId } from "../view";
import { BODY_TOP, chrome, type Hint, LEFT, quietHint, RIGHT, text } from "./chrome";
import { peakRate } from "./cockpit";
import { alertLine } from "./inbox";

export const DIAGNOSIS_ROWS = 4;
const MARK_WIDTH = 30;
const LABEL_X = LEFT + MARK_WIDTH;
const LABEL_PX = RIGHT - LABEL_X - 12;

type ProgressStep = IncidentIn<"diagnosing">["stage"]["steps"][number];

const MARK: Record<ProgressStep["status"], string> = {
  done: "√",
  running: "▶",
  failed: "×",
};

/** The layout of a card waiting on an agent: a mark per row, the rows, what the alert says broke,
 * and the incident's facts. */
function agentPage(
  screen: ScreenId,
  state: AppState,
  incident: Incident,
  hint: Hint,
  marks: string[],
  rows: string[],
): Page {
  const rate = peakRate(incident.errorRateSeries);
  return chrome(screen, state, `[${incident.severity}] SENTRY ALERT · ${incident.service}`, hint, [
    text({
      id: 5,
      name: "marks",
      x: LEFT,
      y: BODY_TOP + 4,
      width: MARK_WIDTH,
      lines: DIAGNOSIS_ROWS,
      content: marks.join("\n"),
      brightness: 4,
    }),
    text({
      id: 6,
      name: "steps",
      x: LABEL_X,
      y: BODY_TOP + 4,
      width: RIGHT - LABEL_X,
      lines: DIAGNOSIS_ROWS,
      content: rows.map((row) => fitWidth(row, LABEL_PX)).join("\n"),
      brightness: 4,
    }),
    text({
      id: 7,
      name: "alert",
      x: LEFT,
      y: 170,
      width: RIGHT - LEFT,
      lines: 1,
      content: alertLine(incident.issues[0] as Incident["issues"][number], RIGHT - LEFT - 12),
      brightness: 3,
    }),
    text({
      id: 8,
      name: "meta",
      x: LEFT,
      y: 205,
      width: RIGHT - LEFT,
      lines: 1,
      content: [incident.incidentId, `opened ${formatClock(incident.openedAt)}`, rate]
        .filter((part) => part !== null)
        .join(" · "),
      brightness: 2,
    }),
  ]);
}

export function renderDiagnosing(state: AppState, incident: IncidentIn<"diagnosing">): Page {
  // The newest steps matter most; older ones scroll off the top.
  const steps = incident.stage.steps.slice(-DIAGNOSIS_ROWS);
  const waiting = steps.length === 0;
  return agentPage(
    "diagnosing",
    state,
    incident,
    quietHint("Claude is on it · 2×TAP inbox"),
    waiting ? ["▶"] : steps.map((s) => MARK[s.status]),
    waiting ? ["Starting the Claude agent…"] : steps.map((s) => glassText(s.label)),
  );
}

/** "Next in line", "2nd in line", "3rd in line": a 0-based place among the queued incidents. */
export function placeInLine(place: number): string {
  if (place === 0) return "Next in line";
  const n = place + 1;
  const suffix =
    n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${n}${suffix} in line`;
}

export function renderQueued(
  state: AppState,
  incident: IncidentIn<"queued">,
  board: BoardMessage,
): Page {
  const busy = board.incidents
    .filter((i) => i.stage.phase === "diagnosing")
    .map((i) => `${i.incidentId} ${i.service}`);
  const queued = board.incidents.filter((i) => i.stage.phase === "queued");
  const place = Math.max(
    0,
    queued.findIndex((i) => i.incidentId === incident.incidentId),
  );
  const agents = `${board.agents.running} of ${board.agents.max} agents busy`;
  return agentPage(
    "queued",
    state,
    incident,
    quietHint("Nothing to do · 2×TAP inbox"),
    ["○"],
    [
      "Waiting for a free agent",
      busy.length === 0 ? agents : `${agents}: ${busy.join(", ")}`,
      placeInLine(place),
    ],
  );
}
