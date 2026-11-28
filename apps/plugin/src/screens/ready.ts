import {
  HOLD_TO_ACCEPT_MS,
  type IncidentIn,
  type Proposal,
  type ProposalKind,
  type PullRequestDetail,
} from "@oncall-hud/protocol";
import type { Brightness, Page } from "../page";
import { PR_GUTTER_PX, type PrRow, type PrTier, prRows } from "../pr-rows";
import type { AppState } from "../state";
import { fitWidth, glassText, textWidth } from "../text";
import { type DecisionIncident, type Hold, PR_LINES, slotProposal } from "../view";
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
  TEXT_PX,
  text,
} from "./chrome";
import { testResult } from "./cockpit";

const HOLD_CELLS = 20;
const ACTION_KEY_WIDTH = 96;
/** The room for an action's text, right of its key. */
const ACTION_PX = TEXT_PX - ACTION_KEY_WIDTH;
const IDLE_CAPTION = "Hold 2 s to merge · 3 s to undo";

function holdState(
  hold: Hold,
  now: number,
  hasDetail: boolean,
): { filled: number; caption: string; hint: Hint } {
  const hint = quietHint(
    hasDetail ? "HOLD 2 s merge · 2×TAP PR · TAP back" : "HOLD the ring 2 s to merge · TAP back",
  );
  switch (hold.kind) {
    case "idle":
      return { filled: 0, caption: IDLE_CAPTION, hint };
    case "holding": {
      const held = Math.min(HOLD_TO_ACCEPT_MS, Math.max(0, now - hold.since));
      return {
        filled: (held / HOLD_TO_ACCEPT_MS) * HOLD_CELLS,
        caption: `Holding… ${(held / 1000).toFixed(1)} s of 2.0 s`,
        hint,
      };
    }
    case "released_early":
      return {
        filled: 0,
        caption: IDLE_CAPTION,
        hint: loudHint("Released early · nothing sent · hold the full 2 s"),
      };
    case "sent":
      return { filled: HOLD_CELLS, caption: "Accepted · waiting for the server…", hint };
  }
}

const CONFIRM_WORD: Record<ProposalKind, string> = {
  fix: "MERGE",
  revert: "REVERT",
  rollback: "ROLLBACK",
};

const MERGE_WHAT: Record<ProposalKind, string> = {
  fix: "PR",
  revert: "revert PR",
  rollback: "rollback PR",
};

/** "Merge revert PR #42 · npm test 17/17 √": the command is cut, never the PR or the result. */
function mergeRow(kind: ProposalKind, proposal: Proposal): string {
  const head = `Merge ${MERGE_WHAT[kind]} #${proposal.pullRequest.number} · `;
  const result = ` ${testResult(proposal.tests)}`;
  const room = ACTION_PX - textWidth(head) - textWidth(result);
  return `${head}${fitWidth(proposal.tests.command, room)}${result}`;
}

/** The rows of key and action for a confirm screen: two columns of three lines. */
function actionColumns(rows: [string, string][]) {
  return [
    text({
      id: 5,
      name: "keys",
      x: LEFT,
      y: BODY_TOP + 4,
      width: ACTION_KEY_WIDTH,
      lines: 3,
      content: rows.map(([key]) => key).join("\n"),
      brightness: 2,
    }),
    text({
      id: 6,
      name: "actions",
      x: LEFT + ACTION_KEY_WIDTH,
      y: BODY_TOP + 4,
      width: FULL_WIDTH - ACTION_KEY_WIDTH,
      lines: 3,
      content: rows.map(([, value]) => fitWidth(value, ACTION_PX)).join("\n"),
      brightness: 4,
    }),
  ];
}

export function renderAcceptConfirm(
  state: AppState,
  incident: DecisionIncident,
  kind: ProposalKind,
  proposal: Proposal,
  hold: Hold,
): Page {
  const id = incident.incidentId;
  const rows: [string, string][] =
    kind === "rollback"
      ? [
          ["GitHub", mergeRow(kind, proposal)],
          [CHAT, `Page the backup on-call in ${CHAT}`],
          ["Notion", `Mark ${id} escalated`],
        ]
      : [
          ["GitHub", mergeRow(kind, proposal)],
          [CHAT, `Post the ${kind} to ${CHAT}`],
          ["Notion", `Write the ${id} post-mortem after the watch`],
        ];
  const progress = holdState(hold, state.now, proposal.pullRequest.detail !== undefined);
  return chrome(
    "accept_confirm",
    state,
    `CONFIRM ${CONFIRM_WORD[kind]} · PR #${proposal.pullRequest.number} · ${incident.service}`,
    progress.hint,
    [
      ...actionColumns(rows),
      text({
        id: 7,
        name: "bar",
        x: LEFT,
        y: 152,
        width: FULL_WIDTH,
        lines: 1,
        content: bar(progress.filled, HOLD_CELLS),
        brightness: 4,
      }),
      text({
        id: 8,
        name: "caption",
        x: LEFT,
        y: 190,
        width: FULL_WIDTH,
        lines: 1,
        content: progress.caption,
        brightness: 3,
      }),
    ],
  );
}

/** "#41", "#41 and #42": every PR the incident holds open. */
function openPrs(incident: IncidentIn<"ready">): number[] {
  return (["fix", "revert"] as const).flatMap((kind) => {
    const proposal = slotProposal(incident, kind);
    return proposal === null ? [] : [proposal.pullRequest.number];
  });
}

export function renderRejectConfirm(
  state: AppState,
  incident: IncidentIn<"ready">,
  sent: boolean,
): Page {
  const prs = openPrs(incident);
  const fix = incident.stage.fix;
  const lone = prs.length === 1 && fix !== undefined && incident.stage.revert === undefined;
  const close =
    prs.length === 0
      ? "Stop the revert being prepared"
      : `Close PR ${prs.map((n) => `#${n}`).join(" and ")} with a rejection note`;
  const summary =
    fix === undefined
      ? `Revert: ${incident.stage.revert?.commit.subject ?? ""}`
      : `Agent fix: ${glassText(fix.proposal.summary)}`;
  return chrome(
    "reject_confirm",
    state,
    lone
      ? `REJECT FIX · PR #${prs[0]} · ${incident.service}`
      : `REJECT ALL · ${incident.incidentId} · ${incident.service}`,
    quietHint(sent ? "Rejected · waiting for the server…" : "TAP reject and page · SCROLL back"),
    [
      ...actionColumns([
        ["GitHub", close],
        ["Page", "The backup on-call, for manual triage"],
        ["Notion", `Mark ${incident.incidentId} escalated`],
      ]),
      text({
        id: 7,
        name: "summary",
        x: LEFT,
        y: 152,
        width: FULL_WIDTH,
        lines: 1,
        content: fitWidth(summary, TEXT_PX),
        brightness: 2,
      }),
    ],
  );
}

/** The reject confirm for a regression: keep the merge, drop the rollback, page a person. */
export function renderKeepConfirm(
  state: AppState,
  incident: IncidentIn<"regressed">,
  sent: boolean,
): Page {
  const merged = incident.stage.merged.proposal.pullRequest.number;
  const rollback = slotProposal(incident, "rollback");
  const github =
    rollback === null
      ? `Keep PR #${merged} on main, stop the rollback`
      : `Keep PR #${merged} on main, close rollback #${rollback.pullRequest.number}`;
  return chrome(
    "keep_confirm",
    state,
    `KEEP MERGE · PR #${merged} · ${incident.service}`,
    quietHint(sent ? "Kept · waiting for the server…" : "TAP keep and page · SCROLL back"),
    actionColumns([
      ["GitHub", github],
      ["Page", "The backup on-call, for manual triage"],
      ["Notion", `Mark ${incident.incidentId} escalated`],
    ]),
  );
}

// Colour cannot mark a diff on a monochrome lens, so each kind of line gets its own container and
// brightness, and a bright gutter repeats the marker: file headings and added lines at full
// brightness, context dimmer, removed lines dimmest.
const TIERS: { tier: PrTier; id: number; brightness: Brightness }[] = [
  { tier: "bright", id: 6, brightness: 4 },
  { tier: "context", id: 7, brightness: 2 },
  { tier: "removed", id: 8, brightness: 0 },
];

export function renderPrDetail(
  state: AppState,
  proposal: Proposal,
  detail: PullRequestDetail,
  line: number,
): Page {
  const pr = proposal.pullRequest;
  const rows = prRows(detail);
  const total = rows.length;
  const shown = rows.slice(line, line + PR_LINES);
  const position = total === 0 ? " · no changes" : ` · ${line + 1}–${line + shown.length}/${total}`;
  const head = `PR #${pr.number} · `;
  // Sized for the widest position, so the title does not change length as the wearer scrolls.
  const widest = total === 0 ? position : ` · ${total}–${total}/${total}`;
  const titleBudget = TEXT_PX - textWidth(`${head}${widest}`);
  const column = (pick: (row: PrRow) => string) => shown.map(pick).join("\n");
  return chrome(
    "pr_detail",
    state,
    `${head}${fitWidth(detail.title, titleBudget)}${position}`,
    quietHint("SCROLL page · TAP back to merge"),
    [
      text({
        id: 5,
        name: "gutter",
        x: LEFT,
        y: BODY_TOP + 4,
        width: PR_GUTTER_PX,
        lines: PR_LINES,
        content: column((row) => row.marker),
        brightness: 4,
      }),
      ...TIERS.map(({ tier, id, brightness }) =>
        text({
          id,
          name: `diff-${tier}`,
          x: LEFT + PR_GUTTER_PX,
          y: BODY_TOP + 4,
          width: FULL_WIDTH - PR_GUTTER_PX,
          lines: PR_LINES,
          content: column((row) => (row.tier === tier ? row.text : "")),
          brightness,
        }),
      ),
    ],
  );
}
