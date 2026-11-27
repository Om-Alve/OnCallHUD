import {
  acceptable,
  type BoardMessage,
  type Incident,
  needsYou,
  type ReadyStage,
} from "@oncall-hud/protocol";
import type { Page } from "../page";
import { type AppState, serverNow } from "../state";
import { fitWidth, glassText, textWidth } from "../text";
import { INBOX_ROWS } from "../view";
import { BODY_TOP, chrome, FULL_WIDTH, LEFT, linesHeight, quietHint, spread, text } from "./chrome";
import { clockLeft, rateWithTrend } from "./cockpit";
import { undoSecondsLeft } from "./outcome";

/** The text budget of a row's line, as the title line has. */
export const ROW_PX = FULL_WIDTH - 12;
const CURSOR = "▶ ";
// As wide as the cursor, so the severities line up.
const NO_CURSOR = "     ";
// The second line starts under the incident id.
const INDENT = " ".repeat(11);
/** The least room between a line's text and what it shows at the right end. */
const GAP_PX = 16;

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

/** What the incident is doing, or what it waits for. */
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

/**
 * An error title in `maxWidth` px. Its end usually names what differs ("(reading 'zip')") and its
 * middle is the runtime's boilerplate, so the error's class and the last whole words are kept:
 * "TypeError: …of null (reading 'zip')". A title without a class loses its end.
 */
export function fitErrorTitle(title: string, maxWidth: number): string {
  if (textWidth(title) <= maxWidth) return title;
  const kind = /^[\w.$]+: /.exec(title)?.[0];
  if (kind === undefined) return fitWidth(title, maxWidth);
  const head = `${kind}…`;
  const words = title.slice(kind.length).split(" ");
  let tail = "";
  while (words.length > 1) {
    const next = `${words.at(-1)}${tail === "" ? "" : ` ${tail}`}`;
    if (textWidth(head) + textWidth(next) > maxWidth) break;
    tail = next;
    words.pop();
  }
  return tail === "" ? fitWidth(title, maxWidth) : `${head}${tail}`;
}

/**
 * What the alert says broke, in `maxWidth` px: the error's title, then where it was thrown when
 * that fits whole: "RangeError: Invalid array length · POST /inventory/reserve". The culprit is
 * dropped first; the title gives up its middle only when it alone is too long.
 */
export function alertLine(issue: Incident["issues"][number], maxWidth: number): string {
  const title = fitErrorTitle(glassText(issue.title.trim()), maxWidth);
  const culprit = glassText(issue.culprit.trim());
  if (title === "") return fitWidth(culprit, maxWidth);
  const both = `${title} · ${culprit}`;
  return culprit === "" || textWidth(both) > maxWidth ? title : both;
}

/**
 * The one line that tells the incident from the others: the agent's cause once there is one,
 * the fix that was merged once that is what the incident is about, and before the diagnosis
 * what the alert said.
 */
export function incidentWhat(incident: Incident, maxWidth: number): string {
  const stage = incident.stage;
  switch (stage.phase) {
    case "ready":
      return fitWidth(glassText(stage.rootCause), maxWidth);
    case "undo_window":
    case "merging": {
      const before = stage.accepted.before;
      return before.phase === "ready"
        ? fitWidth(glassText(before.rootCause), maxWidth)
        : fitWidth(glassText(before.merged.proposal.summary), maxWidth);
    }
    case "watching":
    case "regressed":
      return fitWidth(glassText(stage.merged.proposal.summary), maxWidth);
    default:
      return alertLine(incident.issues[0] as Incident["issues"][number], maxWidth);
  }
}

/**
 * Two lines: "▶ P1  INC-212 · checkout-api ×2" with the status at the right end, then what broke
 * with the peak error rate at the right end. When a line is too long the service is cut first on
 * the first, the description on the second; the id, the issue count, the status and the rate are
 * never cut.
 */
export function inboxRow(incident: Incident, cursor: boolean, now: number): [string, string] {
  const status = inboxStatus(incident, now);
  const count = incident.issues.length > 1 ? ` ×${incident.issues.length}` : "";
  const head = `${cursor ? CURSOR : NO_CURSOR}${incident.severity}  ${incident.incidentId} · `;
  const serviceRoom = ROW_PX - textWidth(head) - textWidth(count) - textWidth(status) - GAP_PX;
  const first = spread(`${head}${fitWidth(incident.service, serviceRoom)}${count}`, status, ROW_PX);
  const rate = rateWithTrend(incident.errorRateSeries);
  const whatRoom = ROW_PX - textWidth(INDENT) - textWidth(rate) - GAP_PX;
  const second = spread(`${INDENT}${incidentWhat(incident, whatRoom)}`, rate, ROW_PX);
  return [first, second];
}

export function inboxTitle(board: BoardMessage): string {
  const open = board.incidents.length;
  const need = board.incidents.filter(needsYou).length;
  return need === 0 ? `INBOX · ${open} OPEN` : `INBOX · ${open} OPEN · ${need} NEED YOU`;
}

/** "▲ 3 above · ▼ 1 below" when rows are out of view; null when every row is shown. */
export function inboxMore(start: number, total: number): string | null {
  const below = total - start - INBOX_ROWS;
  const parts = [
    ...(start > 0 ? [`▲ ${start} above`] : []),
    ...(below > 0 ? [`▼ ${below} below`] : []),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

// A row's own container, so the row under the cursor can be brighter than the rest; its height
// leaves a few pixels between rows, which keeps each pair of lines together.
const ROW_HEIGHT = linesHeight(2);

export function renderInbox(
  state: AppState,
  board: BoardMessage,
  cursor: number,
  start: number,
): Page {
  const now = serverNow(state);
  const rows = board.incidents.slice(start, start + INBOX_ROWS);
  return chrome(
    "inbox",
    state,
    inboxTitle(board),
    quietHint("SCROLL move · TAP open"),
    rows.map((incident, n) =>
      text({
        id: 5 + n,
        name: `row${n + 1}`,
        x: LEFT,
        y: BODY_TOP + 4 + n * ROW_HEIGHT,
        width: FULL_WIDTH,
        lines: 2,
        content: inboxRow(incident, start + n === cursor, now).join("\n"),
        brightness: start + n === cursor ? 4 : 2,
      }),
    ),
    inboxMore(start, board.incidents.length),
  );
}
