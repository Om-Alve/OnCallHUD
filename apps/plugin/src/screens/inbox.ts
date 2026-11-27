import {
  acceptable,
  type BoardMessage,
  type Incident,
  needsYou,
  type ReadyStage,
} from "@oncall-hud/protocol/v2";
import type { Page } from "../page";
import { type AppState, serverNow } from "../state";
import { fitWidth, textWidth } from "../text";
import { INBOX_ROWS } from "../view";
import { BODY_TOP, chrome, LEFT, quietHint, RIGHT, text } from "./chrome";
import { clockLeft, rateWithTrend } from "./cockpit";
import { undoSecondsLeft } from "./outcome";

// Four columns, each its own container: the cursor and severity, the service, the status, and
// the peak error rate. With title, input, rule and hint that is the 8 text containers a page has.
export const INBOX_COLUMNS = [
  { name: "severity", x: LEFT, width: 56 },
  { name: "service", x: LEFT + 56, width: 172 },
  { name: "status", x: LEFT + 228, width: 176 },
  { name: "rate", x: LEFT + 404, width: RIGHT - LEFT - 404 },
] as const;

function readyStatus(incident: Incident, stage: ReadyStage): string {
  const fix = acceptable(incident, "fix").ok;
  const revert = acceptable(incident, "revert").ok;
  if (fix && revert) return "Fix + revert √";
  if (fix) return "Fix ready √";
  if (revert) return "Revert ready √";
  if (stage.fix?.status === "revising") return "Revising fix";
  if (stage.fix?.status === "retesting" || stage.revert?.status === "retesting") {
    return "Re-testing";
  }
  if (stage.revert?.status === "preparing") return "Preparing revert";
  return "Needs you ×";
}

/** The status column: what the incident is doing, or what it waits for. */
export function inboxStatus(incident: Incident, now: number): string {
  const stage = incident.stage;
  switch (stage.phase) {
    case "queued":
      return "Waiting for agent";
    case "diagnosing":
      return "Diagnosing ▶";
    case "ready":
      return readyStatus(incident, stage);
    case "undo_window":
      return `Undo ${undoSecondsLeft(stage.undoDeadline, now)} s`;
    case "merging":
      return "Merging";
    case "watching":
      return `Watching ${clockLeft(stage.watchUntil - now)}`;
    case "regressed":
      return acceptable(incident, "rollback").ok ? "Rollback ready √" : "Errors back ×";
    case "resolved":
    case "escalated":
    case "failed":
      return stage.phase;
  }
}

export function inboxTitle(board: BoardMessage): string {
  const open = board.incidents.length;
  const need = board.incidents.filter(needsYou).length;
  return need === 0 ? `INBOX · ${open} OPEN` : `INBOX · ${open} OPEN · ${need} NEED YOU`;
}

export function renderInbox(
  state: AppState,
  board: BoardMessage,
  cursor: number,
  start: number,
): Page {
  const rows = board.incidents.slice(start, start + INBOX_ROWS);
  const now = serverNow(state);
  const cells: Record<(typeof INBOX_COLUMNS)[number]["name"], (i: Incident, row: number) => string> =
    {
      severity: (i, row) => `${start + row === cursor ? "▶ " : "     "}${i.severity}`,
      // The count of Sentry issues survives a long service name.
      service: (i) => {
        const count = i.issues.length > 1 ? ` ×${i.issues.length}` : "";
        return `${fitWidth(i.service, INBOX_COLUMNS[1].width - 8 - textWidth(count))}${count}`;
      },
      status: (i) => inboxStatus(i, now),
      rate: (i) => rateWithTrend(i.errorRateSeries),
    };
  return chrome(
    "inbox",
    state,
    inboxTitle(board),
    quietHint("SCROLL move · TAP open"),
    INBOX_COLUMNS.map((column, n) =>
      text({
        id: 5 + n,
        name: column.name,
        x: column.x,
        y: BODY_TOP + 4,
        width: column.width,
        lines: INBOX_ROWS,
        content: rows
          .map((incident, row) => fitWidth(cells[column.name](incident, row), column.width - 8))
          .join("\n"),
        brightness: column.name === "rate" ? 2 : 4,
      }),
    ),
  );
}
