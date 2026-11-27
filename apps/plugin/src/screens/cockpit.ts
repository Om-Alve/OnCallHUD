import { renderSparkline } from "@oncall-hud/protocol";
import {
  acceptable,
  type Incident,
  type IncidentIn,
  type ProposalKind,
  type TestRun,
} from "@oncall-hud/protocol/v2";
import { formatClock } from "../format";
import type { Container, Page } from "../page";
import { type AppState, serverNow } from "../state";
import { glassText, wrapBalanced } from "../text";
import {
  type DecisionIncident,
  type MenuItem,
  type ScreenId,
  shownProposal,
  slotProposal,
} from "../view";
import { BODY_TOP, chrome, type Hint, LEFT, loudHint, quietHint, RIGHT, text } from "./chrome";

export const SPARK = { x: 8, y: BODY_TOP, width: 280, height: 128 };
const PANEL_X = 300;
const PANEL_WIDTH = RIGHT - PANEL_X;
// A margin under the container width, so the lens never wraps a line this module already broke.
const PANEL_TEXT_PX = PANEL_WIDTH - 10;
// The protocol sends the series without timestamps: one value a minute, the newest last, as of
// the board the server last built.
export const SERIES_STEP_MS = 60_000;

const CURSOR = "▶ ";
// Five spaces are as wide as "▶ " (about 26 px), so items do not shift when the cursor moves.
const NO_CURSOR = "     ";
const ITEM_GAP = "        ";
// Five items fit the line only with a narrower gap.
const TIGHT_GAP = "   ";

export function menuLabel(item: MenuItem, incident: DecisionIncident): string {
  switch (item) {
    case "fix":
      return incident.stage.phase === "ready" && incident.stage.revert !== undefined
        ? "FIX"
        : "ACCEPT";
    case "revert":
      return "REVERT";
    case "rollback":
      return "ROLLBACK";
    case "voice":
      return "VOICE";
    case "reject":
      return incident.stage.phase === "regressed" ? "KEEP" : "REJECT";
    case "runbook":
      return "RUNBOOK";
  }
}

export function menuLine(menu: MenuItem[], cursor: MenuItem, incident: DecisionIncident): string {
  return menu
    .map((item) => `${item === cursor ? CURSOR : NO_CURSOR}${menuLabel(item, incident)}`)
    .join(menu.length > 4 ? TIGHT_GAP : ITEM_GAP);
}

const KIND_NAME: Record<ProposalKind, string> = {
  fix: "Fix",
  revert: "Revert",
  rollback: "Rollback",
};

/** "18/18 √", "passed √" for a run that judges only the exit code, "17/18 ×". */
export function testResult(tests: TestRun): string {
  if (tests.kind === "uncounted") return "passed √";
  const mark = tests.passed === tests.total && tests.total > 0 ? "√" : "×";
  return `${tests.passed}/${tests.total} ${mark}`;
}

/** "PR #41 · Tests 18/18 √", the badge of a card with one proposal. */
export function testsBadge(pr: number, tests: TestRun): string {
  return `PR #${pr} · Tests ${testResult(tests)}`;
}

const STATUS_WORD = {
  preparing: "preparing…",
  revising: "revising…",
  retesting: "re-testing…",
  failed: "failed ×",
} as const;

/**
 * The badge line for one proposal: the PR and its test result, or the slot's status when it is not
 * tested. A lone fix reads as before ("PR #41 · Tests 18/18 √"); otherwise the kind leads
 * ("Revert #42 · 17/17 √", "Rollback · preparing…").
 */
export function slotBadge(incident: DecisionIncident, kind: ProposalKind): string {
  const stage = incident.stage;
  const slot =
    stage.phase === "regressed" ? stage.rollback : kind === "fix" ? stage.fix : stage.revert;
  const proposal = slotProposal(incident, kind);
  const lone = stage.phase === "ready" && kind === "fix" && stage.revert === undefined;
  const pr = proposal?.pullRequest.number;
  const head = lone
    ? `PR #${pr}`
    : pr === undefined
      ? KIND_NAME[kind]
      : `${KIND_NAME[kind]} #${pr}`;
  if (slot === undefined || proposal === null) {
    return `${head} · ${STATUS_WORD.preparing}`;
  }
  if (slot.status === "tested") {
    return lone
      ? testsBadge(pr as number, proposal.tests)
      : `${head} · ${testResult(proposal.tests)}`;
  }
  return `${head} · ${STATUS_WORD[slot.status]}`;
}

/** The two lines under the badge: what the proposal changes, or what is being done to it. */
function slotText(incident: DecisionIncident, kind: ProposalKind): string {
  const stage = incident.stage;
  if (stage.phase === "regressed") {
    return `Revert of PR #${stage.merged.proposal.pullRequest.number} on main`;
  }
  if (kind === "fix" && stage.fix?.status === "revising") return `"${stage.fix.instruction}"`;
  const proposal = slotProposal(incident, kind);
  if (proposal !== null) return proposal.summary;
  const commit = stage.revert?.commit;
  return commit === undefined ? "" : `Revert ${commit.sha.slice(0, 7)} ${commit.subject}`;
}

function perMinute(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k/min` : `${Math.round(value)}/min`;
}

/** The window's peak, "peak 42/min", with "▲" only while the latest minute is above the one
 * before; null before data arrives. The peak, not the latest minute, leads: a minute after a burst
 * the latest value is 0 while the incident is still open. */
export function peakRate(series: number[]): string | null {
  const last = series.at(-1);
  if (last === undefined) return null;
  return `peak ${rateWithTrend(series)}`;
}

/** "61/min ▲": the peak, rising or not. */
export function rateWithTrend(series: number[]): string {
  const last = series.at(-1) ?? 0;
  const previous = series.at(-2);
  const trend = previous !== undefined && last > previous ? " ▲" : "";
  return `${perMinute(Math.max(0, ...series))}${trend}`;
}

/** "peak 61/min ▲ · 13:59–14:05", the series ending at `end`. */
export function rateLegend(series: number[], end: number): string {
  const rate = peakRate(series);
  if (rate === null) return "… loading the error rate";
  const start = end - (series.length - 1) * SERIES_STEP_MS;
  return `${rate} · ${formatClock(start)}–${formatClock(end)}`;
}

let sparkCache: { key: string; pixels: Uint8Array } | null = null;

function sparkline(series: number[]): Uint8Array {
  const key = series.join(",");
  if (sparkCache?.key !== key) {
    const pixels = renderSparkline(series, { width: SPARK.width, height: SPARK.height });
    sparkCache = { key, pixels };
  }
  return sparkCache.pixels;
}

/** The incident's title: severity, service, id, and how many Sentry issues it covers. */
export function incidentTitle(incident: Incident): string {
  const errors = incident.issues.length > 1 ? ` · ${incident.issues.length} errors` : "";
  return `[${incident.severity}] ${incident.service} · ${incident.incidentId}${errors}`;
}

/**
 * The layout every sparkline card shares: the sparkline and its legend on the left, a two-line
 * block and a three-line block on the right, and a menu line when the card has one. Cursor moves
 * and new text are text upgrades, so the page never rebuilds and the sparkline never blinks.
 */
function sparkPage(
  screen: ScreenId,
  state: AppState,
  incident: Incident,
  title: string,
  hint: Hint,
  upper: string[],
  lower: string[],
  menu: string | null,
): Page {
  const containers: Container[] = [
    {
      kind: "image",
      id: 10,
      name: "spark",
      ...SPARK,
      captures: false,
      pixels: sparkline(incident.errorRateSeries),
    },
    text({
      id: 5,
      name: "legend",
      x: LEFT,
      y: SPARK.y + SPARK.height + 2,
      width: SPARK.x + SPARK.width - LEFT,
      lines: 1,
      content: rateLegend(incident.errorRateSeries, state.board?.serverTime ?? serverNow(state)),
      brightness: 2,
    }),
    text({
      id: 6,
      name: "cause",
      x: PANEL_X,
      y: BODY_TOP - 2,
      width: PANEL_WIDTH,
      lines: 2,
      content: upper.join("\n"),
      brightness: 4,
    }),
    text({
      id: 7,
      name: "fix",
      x: PANEL_X,
      y: BODY_TOP + 64,
      width: PANEL_WIDTH,
      lines: 3,
      content: lower.join("\n"),
      brightness: 4,
    }),
  ];
  if (menu !== null) {
    containers.push(
      text({
        id: 8,
        name: "menu",
        x: LEFT,
        y: 216,
        width: RIGHT - LEFT,
        lines: 1,
        content: menu,
        brightness: 4,
      }),
    );
  }
  return chrome(screen, state, title, hint, containers);
}

function proposalBlock(incident: DecisionIncident, kind: ProposalKind): string[] {
  return [
    slotBadge(incident, kind),
    ...wrapBalanced(glassText(slotText(incident, kind)), PANEL_TEXT_PX, 2),
  ];
}

/** The hint a card shows: what just happened, else the server's notice, else why the proposal on
 * the panel cannot be accepted (the protocol's words), else the gestures. */
function decisionHint(
  incident: DecisionIncident,
  kind: ProposalKind,
  gestures: string,
  hint?: string,
): Hint {
  if (hint !== undefined) return loudHint(hint);
  const notice = incident.stage.notice;
  if (notice !== undefined) return loudHint(`▲ ${notice}`);
  const verdict = acceptable(incident, kind);
  if (!verdict.ok) return loudHint(`▲ ${verdict.reason}`);
  return quietHint(gestures);
}

export function renderCockpit(
  state: AppState,
  incident: IncidentIn<"ready">,
  menu: MenuItem[],
  cursor: MenuItem,
  hint?: string,
): Page {
  const kind = shownProposal(incident, cursor);
  const gestures = menu.includes("voice")
    ? "HOLD speak · TAP open · 2×TAP inbox"
    : "SCROLL move · TAP open · 2×TAP inbox";
  return sparkPage(
    "cockpit",
    state,
    incident,
    incidentTitle(incident),
    decisionHint(incident, kind, gestures, hint),
    wrapBalanced(glassText(incident.stage.rootCause), PANEL_TEXT_PX, 2),
    proposalBlock(incident, kind),
    menuLine(menu, cursor, incident),
  );
}

export function renderRegressed(
  state: AppState,
  incident: IncidentIn<"regressed">,
  menu: MenuItem[],
  cursor: MenuItem,
  hint?: string,
): Page {
  const stage = incident.stage;
  return sparkPage(
    "regressed",
    state,
    incident,
    `[${incident.severity}] ERRORS BACK · ${incident.incidentId} · ${incident.service}`,
    decisionHint(incident, "rollback", "TAP open · SCROLL move · 2×TAP inbox", hint),
    ["Errors after the", `merge: ${stage.eventsSinceMerge}`],
    proposalBlock(incident, "rollback"),
    menuLine(menu, cursor, incident),
  );
}

/** "3:12": minutes and seconds, rounded up so the count reaches 0:00 only at the end. */
export function clockLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function renderWatching(state: AppState, incident: IncidentIn<"watching">): Page {
  const { merged, watchUntil, eventsSinceMerge } = incident.stage;
  const left = watchUntil - serverNow(state);
  // After the grace period one event ends the watch, so events while watching are all early ones.
  const seen =
    eventsSinceMerge === 0
      ? "No errors since the merge"
      : `${eventsSinceMerge} error${eventsSinceMerge === 1 ? "" : "s"} · not deployed yet?`;
  return sparkPage(
    "watching",
    state,
    incident,
    `WATCHING · ${incident.incidentId} · ${incident.service}`,
    quietHint("Nothing to do · 2×TAP inbox"),
    [
      `Merged ${merged.kind} PR #${merged.proposal.pullRequest.number}`,
      `at ${formatClock(merged.mergedAt)}`,
    ],
    [
      left > 0 ? `${clockLeft(left)} left` : "Watch ending…",
      ...wrapBalanced(seen, PANEL_TEXT_PX, 2),
    ],
    null,
  );
}
