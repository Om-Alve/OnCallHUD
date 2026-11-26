import {
  HOLD_TO_ACCEPT_MS,
  type IncidentIn,
  type MatchedRunbook,
  type PullRequestDetail,
} from "@oncall-hud/protocol";
import type { Page } from "../page";
import type { AppState } from "../state";
import { fitWidth, glassText, textWidth, wrapBalanced } from "../text";
import { type Hold, PR_LINES, prLineCount } from "../view";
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
  RIGHT,
  text,
} from "./chrome";
import { testsBadge } from "./cockpit";

const HOLD_CELLS = 20;
const ACTION_KEY_WIDTH = 96;

function actions(rows: [string, string][]): { keys: string; values: string } {
  return {
    keys: rows.map(([key]) => key).join("\n"),
    values: rows
      .map(([, value]) => fitWidth(value, RIGHT - LEFT - ACTION_KEY_WIDTH - 12))
      .join("\n"),
  };
}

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
      return { filled: 0, caption: "Hold 2 s to merge · 3 s to undo", hint };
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
        caption: "Hold 2 s to merge · 3 s to undo",
        hint: loudHint("Released early · nothing sent · hold the full 2 s"),
      };
    case "sent":
      return { filled: HOLD_CELLS, caption: "Accepted · waiting for the server…", hint };
  }
}

export function renderAcceptConfirm(
  state: AppState,
  incident: IncidentIn<"ready">,
  hold: Hold,
): Page {
  const pr = incident.diagnosis.pullRequest;
  const rows = actions([
    ["GitHub", `Merge ${testsBadge(pr)}`],
    [CHAT, `Post the fix to ${CHAT}`],
    ["Notion", `Write the ${incident.incidentId} post-mortem`],
  ]);
  const progress = holdState(hold, state.now, pr.detail !== undefined);
  return chrome(
    "accept_confirm",
    state,
    `CONFIRM MERGE · PR #${pr.number} · ${incident.service}`,
    progress.hint,
    [
      text({
        id: 5,
        name: "keys",
        x: LEFT,
        y: BODY_TOP + 4,
        width: ACTION_KEY_WIDTH,
        lines: 3,
        content: rows.keys,
        brightness: 2,
      }),
      text({
        id: 6,
        name: "actions",
        x: LEFT + ACTION_KEY_WIDTH,
        y: BODY_TOP + 4,
        width: FULL_WIDTH - ACTION_KEY_WIDTH,
        lines: 3,
        content: rows.values,
        brightness: 4,
      }),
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

export function renderRejectConfirm(
  state: AppState,
  incident: IncidentIn<"ready">,
  sent: boolean,
): Page {
  const pr = incident.diagnosis.pullRequest;
  const rows = actions([
    ["GitHub", `Close PR #${pr.number} with a rejection note`],
    ["Page", "The backup on-call, for manual triage"],
    ["Notion", `Mark ${incident.incidentId} escalated`],
  ]);
  return chrome(
    "reject_confirm",
    state,
    `REJECT FIX · PR #${pr.number} · ${incident.service}`,
    sent
      ? quietHint("Rejected · waiting for the server…")
      : quietHint("TAP reject and page · SCROLL back"),
    [
      text({
        id: 5,
        name: "keys",
        x: LEFT,
        y: BODY_TOP + 4,
        width: ACTION_KEY_WIDTH,
        lines: 3,
        content: rows.keys,
        brightness: 2,
      }),
      text({
        id: 6,
        name: "actions",
        x: LEFT + ACTION_KEY_WIDTH,
        y: BODY_TOP + 4,
        width: FULL_WIDTH - ACTION_KEY_WIDTH,
        lines: 3,
        content: rows.values,
        brightness: 4,
      }),
      text({
        id: 7,
        name: "summary",
        x: LEFT,
        y: 152,
        width: FULL_WIDTH,
        lines: 1,
        content: fitWidth(
          `Agent fix: ${glassText(incident.diagnosis.proposedFixOneLiner)}`,
          FULL_WIDTH - 12,
        ),
        brightness: 2,
      }),
    ],
  );
}

/** Lines in the step list. The selected step may take two of them, every other step takes one. */
export const RUNBOOK_LINES = 6;
const CURSOR_WIDTH = 26;
const CHECK_WIDTH = 30;
const STEP_X = LEFT + CURSOR_WIDTH + CHECK_WIDTH;
const STEP_TEXT_PX = RIGHT - STEP_X - 12;

/**
 * The first visible step. The selected step is shown in full on up to two lines and every other
 * step is cut to one line, so the window holds five or six steps. It moves only when the cursor
 * would leave it, and keeps one step of look-ahead below the cursor.
 */
export function runbookWindow(step: number, total: number, selectedLines: number): number {
  const rows = RUNBOOK_LINES - (selectedLines - 1);
  if (total <= rows) return 0;
  return Math.max(0, Math.min(step - (rows - 2), total - rows));
}

export function renderRunbook(state: AppState, runbook: MatchedRunbook, step: number): Page {
  const label = (i: number) => `${i + 1}. ${runbook.steps[i] ?? ""}`;
  const selected = wrapBalanced(label(step), STEP_TEXT_PX, 2);
  const start = runbookWindow(step, runbook.steps.length, selected.length);
  const rows = RUNBOOK_LINES - (selected.length - 1);
  const cursor: string[] = [];
  const checks: string[] = [];
  const steps: string[] = [];
  for (let i = start; i < Math.min(runbook.steps.length, start + rows); i++) {
    const lines = i === step ? selected : [fitWidth(label(i), STEP_TEXT_PX)];
    lines.forEach((line, n) => {
      cursor.push(i === step && n === 0 ? "▶" : "");
      checks.push(n > 0 ? "" : runbook.checkedSteps.includes(i) ? "■" : "□");
      steps.push(n > 0 ? `    ${line}` : line);
    });
  }
  const count = ` · ${runbook.checkedSteps.length}/${runbook.steps.length} done`;
  const titleBudget = FULL_WIDTH - 12 - textWidth(`RUNBOOK · ${count}`);
  return chrome(
    "runbook",
    state,
    `RUNBOOK · ${fitWidth(runbook.title, titleBudget)}${count}`,
    quietHint("SCROLL move · TAP check · 2×TAP back"),
    [
      text({
        id: 5,
        name: "cursor",
        x: LEFT,
        y: BODY_TOP + 4,
        width: CURSOR_WIDTH,
        lines: RUNBOOK_LINES,
        content: cursor.join("\n"),
        brightness: 4,
      }),
      text({
        id: 6,
        name: "checks",
        x: LEFT + CURSOR_WIDTH,
        y: BODY_TOP + 4,
        width: CHECK_WIDTH,
        lines: RUNBOOK_LINES,
        content: checks.join("\n"),
        brightness: 3,
      }),
      text({
        id: 7,
        name: "steps",
        x: STEP_X,
        y: BODY_TOP + 4,
        width: RIGHT - STEP_X,
        lines: RUNBOOK_LINES,
        content: steps.join("\n"),
        brightness: 4,
      }),
    ],
  );
}

const PR_TEXT_PX = FULL_WIDTH - 12;

/** One diff line for the lens: file headings get a mark, code keeps half its indentation. */
export function prLine(line: string): string {
  if (line.startsWith("@@")) return fitWidth(line, PR_TEXT_PX);
  const marker = line[0];
  if (marker === "+" || marker === "-" || marker === " ") {
    const code = line.slice(1);
    const indent = code.length - code.trimStart().length;
    const shown = `${marker === " " ? " " : marker} ${" ".repeat(Math.min(8, Math.ceil(indent / 2)))}${code.trimStart()}`;
    return fitWidth(shown, PR_TEXT_PX);
  }
  return fitWidth(`■ ${line}`, PR_TEXT_PX);
}

export function renderPrDetail(
  state: AppState,
  incident: IncidentIn<"ready">,
  detail: PullRequestDetail,
  line: number,
): Page {
  const pr = incident.diagnosis.pullRequest;
  const all =
    detail.omittedLines > 0
      ? [...detail.lines, `… ${detail.omittedLines} more lines on GitHub`]
      : detail.lines;
  const total = prLineCount(detail);
  const shown = all.slice(line, line + PR_LINES);
  const position = total === 0 ? " · no changes" : ` · ${line + 1}–${line + shown.length}/${total}`;
  const head = `PR #${pr.number} · `;
  const titleBudget = FULL_WIDTH - 12 - textWidth(`${head}${position}`);
  return chrome(
    "pr_detail",
    state,
    `${head}${fitWidth(detail.title, titleBudget)}${position}`,
    quietHint("SCROLL page · TAP back to merge"),
    [
      text({
        id: 5,
        name: "diff",
        x: LEFT,
        y: BODY_TOP + 4,
        width: FULL_WIDTH,
        lines: PR_LINES,
        content: shown.map(prLine).join("\n"),
        brightness: 4,
      }),
    ],
  );
}
