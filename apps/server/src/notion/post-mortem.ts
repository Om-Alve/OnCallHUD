import type {
  AppliedTweak,
  DeviceIdentity,
  IncidentIn,
  MergedChange,
  ProposalKind,
  TestRun,
} from "@oncall-hud/protocol";
import type { PostMortemDetails as PortDetails } from "../ports";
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

const KIND: Record<ProposalKind, string> = { fix: "fix", revert: "revert", rollback: "rollback" };

// Runbooks from the fake adapter carry ids that are not Notion pages; a mention of one fails.
const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function listInWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The paired glasses a decision came from, by the name the owner gave them. */
export function fromGlasses(by: DeviceIdentity | undefined): string {
  return by === undefined ? "from Even G2 glasses" : `from ${by.name}`;
}

function prLabel(merged: MergedChange): string {
  return `PR #${merged.proposal.pullRequest.number}`;
}

function testsLine(tests: TestRun): string {
  return tests.kind === "counted"
    ? `${tests.passed}/${tests.total} tests passing`
    : `${tests.command} passed, without a test count`;
}

export interface PostMortemDetails extends PortDetails {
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
  const { service } = incident;
  const { merged } = incident.stage;
  const { time, date, zone } = clock(
    details.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const day = date(incident.openedAt);
  const stamp = (at: number) => (date(at) === day ? time(at) : `${date(at)} ${time(at)}`);
  const entry = (at: number, ...parts: Inline[]) => bullet(bold(stamp(at)), " — ", ...parts);
  const firstSeenAt = firstSeenBefore(incident, details);
  const resolvedAt = incident.stage.resolvedAt;
  const sinceFirstSeen =
    firstSeenAt === undefined
      ? ""
      : `, ${formatDuration(resolvedAt - firstSeenAt)} from the first error`;
  return [
    heading2("Timeline"),
    paragraph(`Times are ${zone(incident.openedAt)} on ${day}.`),
    ...(firstSeenAt === undefined
      ? []
      : [entry(firstSeenAt, `Sentry first saw the error on ${service}.`)]),
    entry(
      incident.openedAt,
      `Sentry alert on ${service} opened ${incident.incidentId} (`,
      link("issue", sentryUrl(incident)),
      ").",
    ),
    ...(merged.proposal.appliedTweaks ?? []).map((tweak) =>
      entry(tweak.appliedAt, `${asked(tweak)}; Claude updated ${prLabel(merged)}.`),
    ),
    entry(
      merged.mergedAt,
      `${KIND[merged.kind]} approved ${fromGlasses(merged.acceptedBy)}; ${prLabel(merged)} merged.`,
    ),
    entry(
      resolvedAt,
      `no errors for ${formatDuration(details.watchMs)} after the merge; resolved.`,
    ),
    bullet(
      bold("Time to resolve: "),
      firstSeenAt === undefined ? mttr : `${mttr} from the alert${sinceFirstSeen}`,
    ),
  ];
}

function sentryUrl(incident: IncidentIn<"resolved">): string {
  return incident.issues[0]?.url ?? "";
}

// A first-seen time after the alert would be clock skew, not information.
function firstSeenBefore(
  incident: IncidentIn<"resolved">,
  { firstSeenAt }: PostMortemDetails,
): number | undefined {
  return firstSeenAt !== undefined && firstSeenAt < incident.openedAt ? firstSeenAt : undefined;
}

function tweakFix(merged: MergedChange): Block[] {
  return (merged.proposal.appliedTweaks ?? []).map((tweak) =>
    bullet(`Revised after the ${asked(tweak)}.`),
  );
}

function runbookSection(incident: IncidentIn<"resolved">): Block[] {
  const runbook = incident.runbook;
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

function followUps(incident: IncidentIn<"resolved">, rootCause: string | undefined): Block[] {
  const { service } = incident;
  const { merged } = incident.stage;
  const items: Inline[][] = [
    [
      "Keep the regression test from ",
      link(prLabel(merged), merged.proposal.pullRequest.url),
      ` in the required CI checks for ${service}.`,
    ],
    [
      rootCause === undefined
        ? "Review the release that introduced the fault and why review and tests did not catch it."
        : `Review the release that introduced the fault (“${rootCause}”) and why review and tests did not catch it.`,
    ],
    [
      `Add a Sentry alert rule on ${service} for this error signature (`,
      link("Sentry issue", sentryUrl(incident)),
      ").",
    ],
  ];
  const runbook = incident.runbook;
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

/** The post-mortem written into the incident page once the watch after the merge passed. */
export function postMortemBlocks(
  incident: IncidentIn<"resolved">,
  details: PostMortemDetails,
): Block[] {
  const { service, severity } = incident;
  const { merged } = incident.stage;
  const pr = merged.proposal.pullRequest;
  const mttr = formatDuration(details.mttrMs);
  const firstSeenAt = firstSeenBefore(incident, details);
  const resolvedIn =
    firstSeenAt === undefined
      ? `Resolved in ${mttr}. `
      : `Resolved in ${mttr} from the alert, ${formatDuration(incident.stage.resolvedAt - firstSeenAt)} after Sentry first saw the error. `;
  const issues = incident.issues.length;
  const raised =
    issues === 1
      ? `${service} raised a ${severity} Sentry alert. `
      : `${service} raised ${severity} Sentry alerts for ${issues} issues with one suspect. `;
  const traced =
    details.rootCause === undefined
      ? "Claude proposed a "
      : `Claude traced it to “${details.rootCause}” and proposed a `;
  return [
    callout(
      "✅",
      "green_background",
      bold(resolvedIn),
      raised,
      `${traced}${KIND[merged.kind]} in `,
      link(prLabel(merged), pr.url),
      ` (${testsLine(merged.proposal.tests)}), which the on-call engineer approved from Even G2 glasses. No errors came back for ${formatDuration(details.watchMs)} after the merge.`,
    ),
    ...timeline(incident, details, mttr),
    ...(details.rootCause === undefined
      ? []
      : [heading2("Root cause"), paragraph(details.rootCause)]),
    heading2(merged.kind === "fix" ? "Fix" : "Revert"),
    paragraph(merged.proposal.summary),
    ...tweakFix(merged),
    bullet(
      "Pull request: ",
      link(prLabel(merged), pr.url),
      " from branch ",
      code(pr.branch),
      ", merged.",
    ),
    bullet(`Tests: ${testsLine(merged.proposal.tests)} on the branch.`),
    bullet(
      merged.acceptedBy === undefined
        ? "Approved by the on-call engineer from Even G2 glasses."
        : `Approved by the on-call engineer from ${merged.acceptedBy.name} (device ${merged.acceptedBy.deviceId}).`,
    ),
    ...runbookSection(incident),
    ...followUps(incident, details.rootCause),
  ];
}
