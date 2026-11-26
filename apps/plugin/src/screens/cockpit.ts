import { type IncidentIn, type PullRequest, renderSparkline } from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Page } from "../page";
import type { AppState } from "../state";
import { glassText, wrapBalanced } from "../text";
import type { MenuItem } from "../view";
import { BODY_TOP, chrome, type Hint, LEFT, loudHint, quietHint, RIGHT, text } from "./chrome";

export const SPARK = { x: 8, y: BODY_TOP, width: 280, height: 128 };
const PANEL_X = 300;
const PANEL_WIDTH = RIGHT - PANEL_X;
// A margin under the container width, so the lens never wraps a line this module already broke.
const PANEL_TEXT_PX = PANEL_WIDTH - 10;
// The protocol sends the series without timestamps. One value per minute, ending when the incident
// opened, matches the spec's mockup and the fake Metrics adapter.
export const SERIES_STEP_MS = 60_000;

const LABELS: Record<MenuItem, string> = {
  accept: "ACCEPT",
  voice: "VOICE",
  reject: "REJECT",
  runbook: "RUNBOOK",
};
// Five spaces are as wide as "▶ " (about 26 px), so items do not shift when the cursor moves.
const CURSOR = "▶ ";
const NO_CURSOR = "     ";
const ITEM_GAP = "        ";

export function menuLine(menu: MenuItem[], cursor: MenuItem): string {
  return menu
    .map((item) => `${item === cursor ? CURSOR : NO_CURSOR}${LABELS[item]}`)
    .join(ITEM_GAP);
}

export function testsBadge(pr: PullRequest): string {
  const mark = pr.testsPassed === pr.testsTotal && pr.testsTotal > 0 ? "√" : "×";
  return `PR #${pr.number} · Tests ${pr.testsPassed}/${pr.testsTotal} ${mark}`;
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
  const previous = series.at(-2);
  const trend = previous !== undefined && last > previous ? " ▲" : "";
  return `peak ${perMinute(Math.max(...series))}${trend}`;
}

export function rateLegend(series: number[], openedAt: number): string {
  const rate = peakRate(series);
  if (rate === null) return "… loading the error rate";
  const start = openedAt - (series.length - 1) * SERIES_STEP_MS;
  return `${rate} · ${formatClock(start)}–${formatClock(openedAt)}`;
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

function cockpitHint(incident: IncidentIn<"ready">, menu: MenuItem[], hint?: string): Hint {
  if (hint !== undefined) return loudHint(hint);
  if (incident.notice !== undefined) return loudHint(`▲ ${incident.notice}`);
  return quietHint(
    menu.includes("runbook")
      ? "HOLD speak · TAP open · 2×TAP runbook"
      : "HOLD speak · SCROLL move · TAP open",
  );
}

/** One fixed layout for every cockpit state, so cursor moves and new text never rebuild the page
 * and the sparkline never blinks. */
export function renderCockpit(
  state: AppState,
  incident: IncidentIn<"ready">,
  menu: MenuItem[],
  cursor: MenuItem,
  hint?: string,
): Page {
  const { diagnosis } = incident;
  const cause = wrapBalanced(glassText(diagnosis.rootCauseOneLiner), PANEL_TEXT_PX, 2);
  const fix = wrapBalanced(glassText(diagnosis.proposedFixOneLiner), PANEL_TEXT_PX, 2);
  return chrome(
    "cockpit",
    state,
    `[${incident.severity}] ${incident.service} · ${incident.incidentId}`,
    cockpitHint(incident, menu, hint),
    [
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
        content: rateLegend(incident.errorRateSeries, incident.openedAt),
        brightness: 2,
      }),
      text({
        id: 6,
        name: "cause",
        x: PANEL_X,
        y: BODY_TOP - 2,
        width: PANEL_WIDTH,
        lines: 2,
        content: cause.join("\n"),
        brightness: 4,
      }),
      text({
        id: 7,
        name: "fix",
        x: PANEL_X,
        y: BODY_TOP + 64,
        width: PANEL_WIDTH,
        lines: 3,
        content: [testsBadge(diagnosis.pullRequest), ...fix].join("\n"),
        brightness: 4,
      }),
      text({
        id: 8,
        name: "menu",
        x: LEFT,
        y: 216,
        width: RIGHT - LEFT,
        lines: 1,
        content: menuLine(menu, cursor),
        brightness: 4,
      }),
    ],
  );
}
