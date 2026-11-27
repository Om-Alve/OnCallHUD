import {
  acceptedProposal,
  type IncidentIn,
  type ProposalKind,
  type RecentIncident,
  UNDO_WINDOW_MS,
} from "@oncall-hud/protocol/v2";
import { formatClock, formatDuration } from "../format";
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

const BACK = quietHint("TAP back");
const NOTHING = quietHint("Nothing to do · 2×TAP inbox");

/** Whole seconds left in the undo window, as the countdown shows them. */
export function undoSecondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

type Acting = IncidentIn<"undo_window"> | IncidentIn<"merging">;

/** "Merging PR #41", "Merging revert PR #42", "Rolling back via PR #44". */
function mergingWhat(kind: ProposalKind, pr: number): string {
  switch (kind) {
    case "fix":
      return `Merging PR #${pr}`;
    case "revert":
      return `Merging revert PR #${pr}`;
    case "rollback":
      return `Rolling back via PR #${pr}`;
  }
}

/** What follows the merge: the other proposal's PR closes and the watch starts; a rollback pages. */
function thenLine(incident: Acting): string {
  const { accepted } = incident.stage;
  if (accepted.kind === "rollback") return `Then: page the backup on-call in ${CHAT}`;
  const other = accepted.kind === "fix" ? accepted.before.revert : accepted.before.fix;
  const pr = other !== undefined && "proposal" in other ? other.proposal : undefined;
  return pr === undefined
    ? "Then: watch the error rate"
    : `Then: close PR #${pr.pullRequest.number} · watch the error rate`;
}

function acceptedBadge(incident: Acting): string {
  const proposal = acceptedProposal(incident.stage);
  return testsBadge(proposal.pullRequest.number, proposal.tests);
}

export function renderUndo(
  state: AppState,
  incident: IncidentIn<"undo_window">,
  undoSent: boolean,
): Page {
  const { stage } = incident;
  const pr = acceptedProposal(stage).pullRequest.number;
  const now = serverNow(state);
  // A saved undo window is long over on the server; counting it down would show a false deadline.
  const restored = state.restored !== null;
  const left = restored ? 0 : Math.max(0, stage.undoDeadline - now);
  const seconds = restored ? 0 : undoSecondsLeft(stage.undoDeadline, now);
  const what = mergingWhat(stage.accepted.kind, pr);
  const headline = restored
    ? `Accepted PR #${pr} · outcome not known yet`
    : seconds > 0
      ? `${what} in ${seconds}…`
      : `${what}…`;
  return chrome(
    "undo",
    state,
    `ACCEPTED · PR #${pr} · ${incident.service}`,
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
        content: [acceptedBadge(incident), thenLine(incident)].join("\n"),
        brightness: 2,
      }),
    ],
  );
}

export function renderMerging(state: AppState, incident: IncidentIn<"merging">): Page {
  const pr = acceptedProposal(incident.stage).pullRequest.number;
  return statusPage(
    "merging",
    state,
    `MERGING · PR #${pr} · ${incident.service}`,
    NOTHING,
    { lines: [`▶ ${mergingWhat(incident.stage.accepted.kind, pr)}…`], brightness: 4 },
    { lines: [acceptedBadge(incident), thenLine(incident)], brightness: 2 },
  );
}

type Closed<P extends RecentIncident["stage"]["phase"]> = RecentIncident & {
  stage: Extract<RecentIncident["stage"], { phase: P }>;
};

const KIND_NAME: Record<ProposalKind, string> = {
  fix: "Fix",
  revert: "Revert",
  rollback: "Rollback",
};

export function renderResolved(state: AppState, recent: Closed<"resolved">): Page {
  const { merged, resolvedAt } = recent.stage;
  return statusPage(
    "resolved",
    state,
    `RESOLVED · ${recent.incidentId} · ${recent.service}`,
    BACK,
    {
      lines: [
        `√ ${KIND_NAME[merged.kind]} PR #${merged.proposal.pullRequest.number} merged · no errors for ${formatDuration(resolvedAt - merged.mergedAt)}`,
        `Resolved at ${formatClock(resolvedAt)}`,
      ],
      brightness: 4,
    },
    {
      lines: [`Posted to ${CHAT}`, `Post-mortem for ${recent.incidentId} written to Notion`],
      brightness: 2,
    },
  );
}

/** Rejected on the lens, or errors continued and the engineer kept the merge. */
export function renderEscalated(state: AppState, recent: Closed<"escalated">): Page {
  const { stage } = recent;
  const kept = stage.merged?.proposal.pullRequest.number;
  return statusPage(
    "escalated",
    state,
    `ESCALATED · ${recent.incidentId} · ${recent.service}`,
    BACK,
    {
      lines: [
        stage.reason === "kept_after_regression" && kept !== undefined
          ? `× Errors continued · PR #${kept} kept on main`
          : "× Rejected · every PR closed",
        "Backup on-call paged",
      ],
      brightness: 4,
    },
    {
      lines: [
        `Escalated at ${formatClock(stage.escalatedAt)}`,
        `Posted to ${CHAT} · incident log updated`,
      ],
      brightness: 2,
    },
  );
}

export function renderRolledBack(state: AppState, recent: Closed<"escalated">): Page {
  const { stage } = recent;
  const merged = stage.merged?.proposal.pullRequest.number;
  const rollback = stage.rollback;
  return statusPage(
    "rolled_back",
    state,
    `ROLLED BACK · ${recent.incidentId} · ${recent.service}`,
    BACK,
    {
      lines: [
        merged === undefined
          ? "× Errors continued · rolled back"
          : `× Errors continued · PR #${merged} rolled back`,
        "Backup on-call paged",
      ],
      brightness: 4,
    },
    {
      lines: [
        rollback === undefined
          ? `Rolled back at ${formatClock(stage.escalatedAt)}`
          : `Rollback PR #${rollback.proposal.pullRequest.number} merged at ${formatClock(rollback.mergedAt)}`,
        `Posted to ${CHAT} · incident log updated`,
      ],
      brightness: 2,
    },
  );
}

export function renderFailed(state: AppState, recent: Closed<"failed">): Page {
  return statusPage(
    "failed",
    state,
    `NEEDS A HUMAN · ${recent.incidentId} · ${recent.service}`,
    BACK,
    {
      lines: ["× Claude could not fix it", "Backup on-call paged"],
      brightness: 4,
    },
    { lines: wrapBalanced(glassText(recent.stage.reason), TEXT_PX, 3), brightness: 2 },
  );
}
