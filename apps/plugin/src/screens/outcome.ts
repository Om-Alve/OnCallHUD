import { type IncidentIn, UNDO_WINDOW_MS } from "@oncall-hud/protocol";
import { formatDuration } from "../format";
import type { Brightness, Page } from "../page";
import { type AppState, serverNow } from "../state";
import { glassText, wrapBalanced } from "../text";
import type { ScreenId } from "../view";
import {
  BODY_TOP,
  bar,
  CHAT,
  chrome,
  FULL_WIDTH,
  type Hint,
  LEFT,
  loudHint,
  quietHint,
  text,
} from "./chrome";
import { testsBadge } from "./cockpit";

const TEXT_PX = FULL_WIDTH - 12;
export const UNDO_CELLS = 26;

interface Block {
  lines: string[];
  brightness: Brightness;
}

/** A status screen: a bright headline block, then a dimmer detail block under it. */
function statusPage(
  screen: ScreenId,
  state: AppState,
  title: string,
  hint: Hint,
  headline: Block,
  detail: Block,
): Page {
  const headlineY = BODY_TOP + 8;
  return chrome(screen, state, title, hint, [
    text({
      id: 5,
      name: "headline",
      x: LEFT,
      y: headlineY,
      width: FULL_WIDTH,
      lines: 3,
      content: headline.lines.join("\n"),
      brightness: headline.brightness,
    }),
    text({
      id: 6,
      name: "detail",
      x: LEFT,
      y: headlineY + 27 * 3 + 16,
      width: FULL_WIDTH,
      lines: 3,
      content: detail.lines.join("\n"),
      brightness: detail.brightness,
    }),
  ]);
}

const BACK = quietHint("TAP back to standby");
const NOTHING = quietHint("Nothing to do · the lens updates by itself");

export function renderRevising(state: AppState, incident: IncidentIn<"tweaking">): Page {
  const pr = incident.diagnosis.pullRequest;
  return statusPage(
    "revising",
    state,
    `REVISING FIX · PR #${pr.number} · ${incident.service}`,
    NOTHING,
    { lines: wrapBalanced(`"${incident.instruction}"`, TEXT_PX, 3), brightness: 4 },
    {
      lines: [`▶ Claude is updating PR #${pr.number}`, "and re-running the tests…"],
      brightness: 2,
    },
  );
}

/** Whole seconds left in the undo window, as the countdown shows them. */
export function undoSecondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function renderUndo(
  state: AppState,
  incident: IncidentIn<"undo_window">,
  undoSent: boolean,
): Page {
  const pr = incident.diagnosis.pullRequest;
  const now = serverNow(state);
  // A saved undo window is long over on the server; counting it down would show a false deadline.
  const restored = state.restored !== null;
  const left = restored ? 0 : Math.max(0, incident.undoDeadline - now);
  const seconds = restored ? 0 : undoSecondsLeft(incident.undoDeadline, now);
  const headline = restored
    ? `Accepted PR #${pr.number} · outcome not known yet`
    : seconds > 0
      ? `Merging PR #${pr.number} in ${seconds}…`
      : `Merging PR #${pr.number}…`;
  return chrome(
    "undo",
    state,
    `ACCEPTED · PR #${pr.number} · ${incident.service}`,
    undoSent ? quietHint("Undo sent · waiting for the server…") : loudHint("TAP or SCROLL to undo"),
    [
      text({
        id: 5,
        name: "headline",
        x: LEFT,
        y: BODY_TOP + 8,
        width: FULL_WIDTH,
        lines: 1,
        content: headline,
        brightness: 4,
      }),
      text({
        id: 6,
        name: "bar",
        x: LEFT,
        y: BODY_TOP + 52,
        width: FULL_WIDTH,
        lines: 1,
        content: bar((left / UNDO_WINDOW_MS) * UNDO_CELLS, UNDO_CELLS),
        brightness: 4,
      }),
      text({
        id: 7,
        name: "detail",
        x: LEFT,
        y: BODY_TOP + 104,
        width: FULL_WIDTH,
        lines: 2,
        content: [testsBadge(pr), `Then: post to ${CHAT} · write the post-mortem`].join("\n"),
        brightness: 2,
      }),
    ],
  );
}

export function renderMerging(state: AppState, incident: IncidentIn<"executing">): Page {
  const pr = incident.diagnosis.pullRequest;
  return statusPage(
    "merging",
    state,
    `MERGING · PR #${pr.number} · ${incident.service}`,
    NOTHING,
    { lines: [`▶ Merging PR #${pr.number}…`], brightness: 4 },
    {
      lines: [testsBadge(pr), `Posting to ${CHAT} · writing the post-mortem`],
      brightness: 2,
    },
  );
}

export function renderResolved(state: AppState, incident: IncidentIn<"resolved">): Page {
  const pr = incident.diagnosis.pullRequest;
  const verb = pr.status === "MERGED" ? "merged" : "approved for merge";
  return statusPage(
    "resolved",
    state,
    `RESOLVED · ${incident.incidentId} · ${incident.service}`,
    BACK,
    {
      lines: [
        `√ PR #${pr.number} ${verb}`,
        `Resolved in ${formatDuration(incident.resolvedAt - incident.openedAt)}`,
      ],
      brightness: 4,
    },
    {
      lines: [`Posted to ${CHAT}`, `Post-mortem for ${incident.incidentId} written to Notion`],
      brightness: 2,
    },
  );
}

export function renderEscalated(state: AppState, incident: IncidentIn<"escalated">): Page {
  const pr = incident.diagnosis.pullRequest;
  return statusPage(
    "escalated",
    state,
    `ESCALATED · ${incident.incidentId} · ${incident.service}`,
    BACK,
    {
      lines: [`× PR #${pr.number} closed`, "Backup on-call paged"],
      brightness: 4,
    },
    {
      lines: [
        `Escalated ${formatDuration(incident.escalatedAt - incident.openedAt)} after the alert`,
        `Posted to ${CHAT} · incident log updated`,
      ],
      brightness: 2,
    },
  );
}

export function renderFailed(state: AppState, incident: IncidentIn<"failed">): Page {
  return statusPage(
    "failed",
    state,
    `NEEDS A HUMAN · ${incident.incidentId} · ${incident.service}`,
    BACK,
    {
      lines: ["× Claude could not fix it", "Backup on-call paged"],
      brightness: 4,
    },
    { lines: wrapBalanced(glassText(incident.reason), TEXT_PX, 3), brightness: 2 },
  );
}
