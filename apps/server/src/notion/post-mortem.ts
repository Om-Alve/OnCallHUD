import type { AppliedTweak, Diagnosis, IncidentIn, PullRequestStatus } from "@oncall-hud/protocol";
import {
  type Block,
  bold,
  bullet,
  callout,
  code,
  heading2,
  type Inline,
  link,
  pageMention,
  paragraph,
  todo,
} from "./blocks";

/** "42 s", "1 min 42 s", "2 min", "1 h 5 min". */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${totalMinutes} min` : `${totalMinutes} min ${seconds} s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

const PR_OUTCOME: Record<PullRequestStatus, string> = {
  MERGED: "merged",
  APPROVED: "approved for merge",
  DRAFT: "left open as a draft",
  CLOSED: "closed",
};

// Runbooks from the fake adapter carry ids that are not Notion pages; a mention of one fails.
const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function listInWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function prLabel(diagnosis: Diagnosis): string {
  return `PR #${diagnosis.pullRequest.number}`;
}

export interface PostMortemDetails {
  mttrMs: number;
  /** When Sentry saw the error that raised the alert, if the alert said. */
  firstSeenAt?: number;
  /** IANA zone for the timeline's clock times; the server's own zone by default. */
  timeZone?: string;
}

function clock(timeZone: string) {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const zone = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" });
  return {
    time: (ms: number) => time.format(ms),
    date: (ms: number) => date.format(ms),
    zone: (ms: number) =>
      zone.formatToParts(ms).find((part) => part.type === "timeZoneName")?.value,
  };
}

const ASKED: Record<NonNullable<AppliedTweak["via"]> | "unknown", string> = {
  voice: "asked by voice from Even G2",
  text: "asked in text from Even G2",
  unknown: "asked from Even G2",
};

function asked(tweak: AppliedTweak): string {
  return `on-call engineer ${ASKED[tweak.via ?? "unknown"]}: “${tweak.instruction}”`;
}

function timeline(
  incident: IncidentIn<"resolved">,
  details: PostMortemDetails,
  mttr: string,
): Block[] {
  const { diagnosis, service } = incident;
  const { time, date, zone } = clock(
    details.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const day = date(incident.openedAt);
  const stamp = (at: number) => (date(at) === day ? time(at) : `${date(at)} ${time(at)}`);
  const entry = (at: number, ...parts: Inline[]) => bullet(bold(stamp(at)), " — ", ...parts);
  const firstSeenAt = firstSeenBefore(incident, details);
  const sinceFirstSeen =
    firstSeenAt === undefined
      ? ""
      : `, ${formatDuration(incident.resolvedAt - firstSeenAt)} from the first error`;
  return [
    heading2("Timeline"),
    paragraph(`Times are ${zone(incident.openedAt)} on ${day}.`),
    ...(firstSeenAt === undefined
      ? []
      : [entry(firstSeenAt, `Sentry first saw the error on ${service}.`)]),
    entry(
      incident.openedAt,
      `Sentry alert on ${service} opened ${incident.incidentId} (`,
      link("issue", incident.sentryIssueUrl),
      ").",
    ),
    ...(incident.appliedTweaks ?? []).map((tweak) =>
      entry(tweak.appliedAt, `${asked(tweak)}; Claude updated ${prLabel(diagnosis)}.`),
    ),
    entry(
      incident.resolvedAt,
      `fix approved from Even G2 glasses; ${prLabel(diagnosis)} ${PR_OUTCOME[diagnosis.pullRequest.status]}.`,
    ),
    bullet(
      bold("Time to resolve: "),
      firstSeenAt === undefined ? mttr : `${mttr} from the alert${sinceFirstSeen}`,
    ),
  ];
}

// A first-seen time after the alert would be clock skew, not information.
function firstSeenBefore(
  incident: IncidentIn<"resolved">,
  { firstSeenAt }: PostMortemDetails,
): number | undefined {
  return firstSeenAt !== undefined && firstSeenAt < incident.openedAt ? firstSeenAt : undefined;
}

function tweakFix(incident: IncidentIn<"resolved">): Block[] {
  return (incident.appliedTweaks ?? []).map((tweak) =>
    bullet(`Revised after the ${asked(tweak)}.`),
  );
}

function runbookSection(diagnosis: Diagnosis): Block[] {
  const runbook = diagnosis.matchedRunbook;
  if (!runbook) return [heading2("Runbook"), paragraph("No runbook matched this failure.")];
  const name: Inline = NOTION_ID.test(runbook.notionPageId)
    ? pageMention(runbook.notionPageId)
    : bold(runbook.title);
  return [
    heading2("Runbook"),
    paragraph(
      "Matched ",
      name,
      ". Steps the on-call engineer checked off on the lens during the incident are ticked.",
    ),
    ...runbook.steps.map((step, index) => todo(runbook.checkedSteps.includes(index), step)),
  ];
}

function followUps(incident: IncidentIn<"resolved">): Block[] {
  const { diagnosis, service } = incident;
  const items: Inline[][] = [
    [
      "Keep the regression test from ",
      link(prLabel(diagnosis), diagnosis.pullRequest.url),
      ` in the required CI checks for ${service}.`,
    ],
    [
      `Review the release that introduced the fault (“${diagnosis.rootCauseOneLiner}”) and why review and tests did not catch it.`,
    ],
    [
      `Add a Sentry alert rule on ${service} for this error signature (`,
      link("Sentry issue", incident.sentryIssueUrl),
      ").",
    ],
  ];
  const runbook = diagnosis.matchedRunbook;
  if (!runbook) {
    items.push(["Write a runbook for this failure; none matched it."]);
  } else {
    const skipped = runbook.steps
      .map((_, index) => index)
      .filter((index) => !runbook.checkedSteps.includes(index))
      .map((index) => String(index + 1));
    if (skipped.length > 0) {
      const noun = skipped.length === 1 ? "step" : "steps";
      const verb = skipped.length === 1 ? "was" : "were";
      items.push([
        `Update the ${runbook.title} runbook: ${noun} ${listInWords(skipped)} ${verb} not checked off during this incident.`,
      ]);
    }
  }
  return [heading2("Follow-ups"), ...items.map((parts) => todo(false, ...parts))];
}

/** The post-mortem written into the incident page when the wearer approves the fix. */
export function postMortemBlocks(
  incident: IncidentIn<"resolved">,
  details: PostMortemDetails,
): Block[] {
  const { diagnosis, service, severity } = incident;
  const pr = diagnosis.pullRequest;
  const mttr = formatDuration(details.mttrMs);
  const firstSeenAt = firstSeenBefore(incident, details);
  const resolvedIn =
    firstSeenAt === undefined
      ? `Resolved in ${mttr}. `
      : `Resolved in ${mttr} from the alert, ${formatDuration(incident.resolvedAt - firstSeenAt)} after Sentry first saw the error. `;
  const prOutcome = PR_OUTCOME[pr.status];
  return [
    callout(
      "✅",
      "green_background",
      bold(resolvedIn),
      `${service} raised a ${severity} Sentry alert. Claude traced it to “${diagnosis.rootCauseOneLiner}” and proposed a fix in `,
      link(prLabel(diagnosis), pr.url),
      ` (${pr.testsPassed}/${pr.testsTotal} tests passing), which the on-call engineer approved from Even G2 glasses.`,
    ),
    ...timeline(incident, details, mttr),
    heading2("Root cause"),
    paragraph(diagnosis.rootCauseOneLiner),
    heading2("Fix"),
    paragraph(diagnosis.proposedFixOneLiner),
    ...tweakFix(incident),
    bullet(
      "Pull request: ",
      link(prLabel(diagnosis), pr.url),
      " from branch ",
      code(pr.branch),
      `, ${prOutcome}.`,
    ),
    bullet(`Tests: ${pr.testsPassed}/${pr.testsTotal} passing on the fix branch.`),
    bullet("Approved by the on-call engineer from Even G2 glasses."),
    ...runbookSection(diagnosis),
    ...followUps(incident),
  ];
}
