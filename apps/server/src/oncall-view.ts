import {
  acceptable,
  acceptedProposal,
  type BoardMessage,
  type ChangedFile,
  type ClosedStage,
  type EscalationReason,
  type Incident,
  type IncidentIn,
  needsYou,
  type ProgressStep,
  type ProposalKind,
  type RecentIncident,
  type Slot,
  type TestRun,
} from "@oncall-hud/protocol";

// What the phone page at /oncall draws. The server decides here what each incident offers, with
// the protocol's own `acceptable`, so the page holds no rule of its own and only draws this.

export type DiffLineKind = "file" | "hunk" | "added" | "removed" | "context";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface ProposalView {
  kind: ProposalKind;
  /** "Fix", "Revert" or "Rollback". */
  name: string;
  /** What it changes, or the change being made to it, in one line. */
  summary: string;
  /** Absent until the PR exists. A URL that is not http(s) is left out. */
  pullRequest?: { number: number; url?: string };
  /** "18/18 tests passed", or "npm test passed" for a run that gives no count. */
  tests?: string;
  files: ChangedFile[];
  /** The compact diff the lens shows; the PR on GitHub has the whole of it. */
  diff: DiffLine[];
  omittedLines: number;
  /** The PR head an accept names, or why the proposal cannot be accepted now. */
  accept: { ok: true; headSha: string; label: string } | { ok: false; reason: string };
}

export interface IncidentView {
  incidentId: string;
  /** "[P1] checkout-api · INC-204". */
  title: string;
  /** What the incident waits on. */
  status: string;
  needsYou: boolean;
  /** The alert, the cause and what happened since, one fact a line. */
  lines: string[];
  /** The agent's progress while it diagnoses. */
  steps: ProgressStep[];
  /** The Sentry issues it covers. */
  links: { label: string; url: string }[];
  /** Errors per minute, one value a minute, newest last. */
  errorRateSeries: number[];
  proposals: ProposalView[];
  /** The decision that takes no proposal and pages the backup on-call. */
  reject?: { label: string; effect: string };
  /** The fix can take a typed change. */
  canRevise: boolean;
  /** An accept merges at `deadline`, server time, unless it is undone first. */
  undo?: { deadline: number };
  /** The watch after a merge ends at this server time. */
  watchUntil?: number;
  /** What just went wrong, from the server. */
  notice?: string;
}

export interface RecentView {
  incidentId: string;
  service: string;
  outcome: string;
}

export interface OncallView {
  /** The server's clock, so the page can count down to server timestamps. */
  serverTime: number;
  services: string[];
  incidents: IncidentView[];
  recent: RecentView[];
}

/** The URL if a link may point at it. The page makes links of these, so only http(s) passes. */
function webUrl(url: string): string | undefined {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function diffLine(text: string): DiffLine {
  if (text.startsWith("@@")) return { kind: "hunk", text };
  switch (text[0]) {
    case "+":
      return { kind: "added", text };
    case "-":
      return { kind: "removed", text };
    case " ":
    case undefined:
      return { kind: "context", text };
    default:
      return { kind: "file", text };
  }
}

const KIND_NAME: Record<ProposalKind, string> = {
  fix: "Fix",
  revert: "Revert",
  rollback: "Rollback",
};

const HOLD_LABEL: Record<ProposalKind, string> = {
  fix: "Hold to merge the fix",
  revert: "Hold to merge the revert",
  rollback: "Hold to roll back",
};

function testsText(tests: TestRun): string {
  return tests.kind === "counted"
    ? `${tests.passed}/${tests.total} tests passed`
    : `${tests.command} passed`;
}

/** One proposal slot. `unprepared` is what a slot without a PR yet will change. */
function proposalView(
  incident: Incident,
  kind: ProposalKind,
  slot: Slot,
  unprepared: string,
): ProposalView {
  const proposal = "proposal" in slot ? slot.proposal : undefined;
  const pr = proposal?.pullRequest;
  const url = pr && webUrl(pr.url);
  const verdict = acceptable(incident, kind);
  return {
    kind,
    name: KIND_NAME[kind],
    summary:
      slot.status === "revising"
        ? `Revising: "${slot.instruction}"`
        : (proposal?.summary ?? unprepared),
    ...(pr && { pullRequest: { number: pr.number, ...(url && { url }) } }),
    ...(proposal && { tests: testsText(proposal.tests) }),
    files: pr?.detail?.files ?? [],
    diff: (pr?.detail?.lines ?? []).map(diffLine),
    omittedLines: pr?.detail?.omittedLines ?? 0,
    accept: verdict.ok
      ? { ok: true, headSha: verdict.proposal.pullRequest.headSha, label: HOLD_LABEL[kind] }
      : { ok: false, reason: verdict.reason },
  };
}

function readyProposals(incident: IncidentIn<"ready">): ProposalView[] {
  const { fix, revert } = incident.stage;
  return [
    ...(fix ? [proposalView(incident, "fix", fix, "")] : []),
    ...(revert
      ? [
          proposalView(
            incident,
            "revert",
            revert,
            `Revert ${revert.commit.sha.slice(0, 7)} ${revert.commit.subject}`,
          ),
        ]
      : []),
  ];
}

/** "PR #41", "PR #41 and #42". */
function prList(numbers: number[]): string {
  return `PR ${numbers.map((number) => `#${number}`).join(" and ")}`;
}

function rejectEffect(incident: IncidentIn<"ready">, proposals: ProposalView[]): string {
  const prs = proposals.flatMap((proposal) =>
    proposal.pullRequest ? [proposal.pullRequest.number] : [],
  );
  const close = prs.length === 0 ? "Stops the revert being prepared" : `Closes ${prList(prs)}`;
  return `${close}, pages the backup on-call and marks ${incident.incidentId} escalated.`;
}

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

type StageView = Pick<IncidentView, "status"> &
  Partial<Omit<IncidentView, "status" | "incidentId" | "title" | "needsYou">>;

function stageView(incident: Incident): StageView {
  const stage = incident.stage;
  switch (stage.phase) {
    case "queued":
      return { status: "Waiting for a free agent" };
    case "diagnosing":
      return { status: "Claude is diagnosing", steps: stage.steps };
    case "ready": {
      const ready = incident as IncidentIn<"ready">;
      const proposals = readyProposals(ready);
      const fix = stage.fix?.status;
      return {
        status: "Needs your decision",
        lines: [`Cause: ${stage.rootCause}`],
        proposals,
        reject: {
          label: "Reject and page the backup",
          effect: rejectEffect(ready, proposals),
        },
        canRevise: fix === "tested" || fix === "failed",
        ...(stage.notice !== undefined && { notice: stage.notice }),
      };
    }
    case "undo_window": {
      const pr = acceptedProposal(stage).pullRequest.number;
      return {
        status: mergingWhat(stage.accepted.kind, pr),
        undo: { deadline: stage.undoDeadline },
      };
    }
    case "merging": {
      const pr = acceptedProposal(stage).pullRequest.number;
      return { status: `${mergingWhat(stage.accepted.kind, pr)}…` };
    }
    case "watching": {
      const { merged, eventsSinceMerge, watchUntil } = stage;
      return {
        status: "Merged · watching the error rate",
        lines: [
          `Merged the ${merged.kind}, PR #${merged.proposal.pullRequest.number}`,
          eventsSinceMerge === 0
            ? "No errors since the merge"
            : `${eventsSinceMerge} error${eventsSinceMerge === 1 ? "" : "s"} since the merge`,
        ],
        watchUntil,
      };
    }
    case "regressed": {
      const merged = stage.merged.proposal.pullRequest.number;
      const rollback = proposalView(
        incident,
        "rollback",
        stage.rollback,
        `Revert of PR #${merged} on main`,
      );
      const drop =
        rollback.pullRequest === undefined
          ? "stops the rollback"
          : `closes rollback PR #${rollback.pullRequest.number}`;
      return {
        status: "Errors came back after the merge",
        lines: [`${stage.eventsSinceMerge} errors since PR #${merged} merged`],
        proposals: [rollback],
        reject: {
          label: "Keep the merge and page the backup",
          effect: `Keeps PR #${merged} on main, ${drop}, pages the backup on-call and marks ${incident.incidentId} escalated.`,
        },
        ...(stage.notice !== undefined && { notice: stage.notice }),
      };
    }
    // The board lists only open incidents; a closed one is in `recent`.
    case "resolved":
    case "escalated":
    case "failed":
      return { status: "Closed" };
  }
}

function incidentView(incident: Incident): IncidentView {
  const [first, ...others] = incident.issues;
  const more =
    others.length === 0 ? [] : [`and ${others.length} more error${others.length === 1 ? "" : "s"}`];
  const { lines = [], ...view } = stageView(incident);
  return {
    incidentId: incident.incidentId,
    title: `[${incident.severity}] ${incident.service} · ${incident.incidentId}`,
    needsYou: needsYou(incident),
    steps: [],
    proposals: [],
    canRevise: false,
    ...view,
    lines: [...(first ? [first.title] : []), ...more, ...lines],
    links: incident.issues.flatMap((issue, index) => {
      const url = webUrl(issue.url);
      const label = incident.issues.length === 1 ? "Sentry issue" : `Sentry issue ${index + 1}`;
      return url === undefined ? [] : [{ label, url }];
    }),
    errorRateSeries: incident.errorRateSeries,
  };
}

const ESCALATED: Record<EscalationReason, string> = {
  rejected: "Rejected · the backup on-call was paged",
  rolled_back: "Rolled back · the backup on-call was paged",
  kept_after_regression: "Merge kept although errors continued · the backup on-call was paged",
};

function outcome(stage: ClosedStage): string {
  switch (stage.phase) {
    case "resolved":
      return `Resolved · merged the ${stage.merged.kind}, PR #${stage.merged.proposal.pullRequest.number}`;
    case "escalated":
      return ESCALATED[stage.reason];
    case "failed":
      return `No fix · ${stage.reason}`;
  }
}

function recentView({ incidentId, service, stage }: RecentIncident): RecentView {
  return { incidentId, service, outcome: outcome(stage) };
}

export function oncallView(board: BoardMessage): OncallView {
  return {
    serverTime: board.serverTime,
    services: board.services,
    incidents: board.incidents.map(incidentView),
    recent: board.recent.map(recentView),
  };
}
