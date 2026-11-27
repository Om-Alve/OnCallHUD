import { z } from "zod";
import { FIX_MAX_CHARS, ROOT_CAUSE_MAX_CHARS } from "./glass";

export const ProgressStepSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  status: z.enum(["running", "done", "failed"]),
});
export type ProgressStep = z.infer<typeof ProgressStepSchema>;

export const PullRequestStatusSchema = z.enum(["DRAFT", "APPROVED", "MERGED", "CLOSED"]);
export type PullRequestStatus = z.infer<typeof PullRequestStatusSchema>;

export const PR_DETAIL_MAX_LINES = 120;
export const PR_DETAIL_LINE_MAX_CHARS = 160;

export const ChangedFileSchema = z.object({
  path: z.string().min(1),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

/** What the wearer can scroll through before merging: the PR title, its files and a compact diff. */
export const PullRequestDetailSchema = z.object({
  title: z.string(),
  files: z.array(ChangedFileSchema),
  /** One entry per diff line: "@@ …" hunk headers and lines starting with "+", "-" or " ". */
  lines: z.array(z.string().max(PR_DETAIL_LINE_MAX_CHARS)).max(PR_DETAIL_MAX_LINES),
  /** Diff lines left out after the first PR_DETAIL_MAX_LINES. */
  omittedLines: z.number().int().nonnegative(),
});
export type PullRequestDetail = z.infer<typeof PullRequestDetailSchema>;

export const MatchedRunbookSchema = z.object({
  title: z.string(),
  notionPageId: z.string(),
  steps: z.array(z.string()),
  checkedSteps: z.array(z.number().int().nonnegative()),
});
export type MatchedRunbook = z.infer<typeof MatchedRunbookSchema>;

export const TweakSourceSchema = z.enum(["voice", "text"]);
export type TweakSource = z.infer<typeof TweakSourceSchema>;

/** A revision Claude made to the fix at the wearer's request. */
export const AppliedTweakSchema = z.strictObject({
  instruction: z.string().min(1),
  /** Absent when the request did not say how it was made. */
  via: TweakSourceSchema.optional(),
  appliedAt: z.number(),
});
export type AppliedTweak = z.infer<typeof AppliedTweakSchema>;

export const IncidentIdSchema = z.string().min(1);
export const ShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

export const SeveritySchema = z.enum(["P1", "P2"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const AlertLevelSchema = z.enum(["fatal", "error", "warning", "info", "debug"]);
export type AlertLevel = z.infer<typeof AlertLevelSchema>;

export function severityOf(level: AlertLevel): Severity {
  return level === "fatal" || level === "error" ? "P1" : "P2";
}

/** The paired device a command came from, as the server knows it from the device's token: its id
 * and the name the owner gave it when approving the pairing. */
export const DeviceIdentitySchema = z.strictObject({
  deviceId: z.string().min(1).max(128),
  name: z.string().min(1).max(40),
});
export type DeviceIdentity = z.infer<typeof DeviceIdentitySchema>;

export const StackFrameSchema = z.strictObject({
  /** As the SDK reported it, often an absolute path on the crashing host. */
  file: z.string().min(1),
  line: z.number().int(),
  function: z.string().min(1),
  inApp: z.boolean(),
});
export type StackFrame = z.infer<typeof StackFrameSchema>;

/**
 * What the server keeps from one Sentry alert: enough to group it, to show it and to start (or
 * restart) the agent on it. The server's webhook parser produces it; it is stored per issue.
 */
export const AlertFactsSchema = z.strictObject({
  issueId: z.string().min(1),
  /** The Sentry project, which names the service. */
  service: z.string().min(1),
  title: z.string().min(1),
  culprit: z.string(),
  issueUrl: z.string(),
  level: AlertLevelSchema,
  /** `event.environment`, e.g. "production". */
  environment: z.string().min(1).optional(),
  /** `event.release`, e.g. "checkout-api@2.14.3"; the deploy the event came from. */
  release: z.string().min(1).optional(),
  /** When the event that raised the alert happened. */
  firstSeenAt: z.number().optional(),
  /** Frames of the crashing exception, innermost (the throwing frame) first. */
  stack: z.array(StackFrameSchema).optional(),
});
export type AlertFacts = z.infer<typeof AlertFactsSchema>;

/** One Sentry issue an incident covers. */
export const IssueSchema = z.strictObject({
  issueId: z.string().min(1),
  title: z.string(),
  culprit: z.string(),
  url: z.string(),
  level: AlertLevelSchema,
  /** Events seen for this issue since the incident opened, as last counted. */
  events: z.number().int().positive(),
  firstSeenAt: z.number(),
  lastSeenAt: z.number(),
});
export type Issue = z.infer<typeof IssueSchema>;

/** The commit the agent named as the one that introduced the bug. */
export const CommitRefSchema = z.strictObject({
  sha: ShaSchema,
  subject: z.string().max(200),
});
export type CommitRef = z.infer<typeof CommitRefSchema>;

/** The main branch as this incident last heard of it. */
export const MainRefSchema = z.strictObject({
  sha: ShaSchema,
  /** The incident whose merge moved main there; absent when someone else pushed. */
  mergedBy: IncidentIdSchema.optional(),
});
export type MainRef = z.infer<typeof MainRefSchema>;

export const ProposalKindSchema = z.enum(["fix", "revert", "rollback"]);
export type ProposalKind = z.infer<typeof ProposalKindSchema>;

export const TEST_COMMAND_MAX_CHARS = 200;

/**
 * The result of the test command a proposal ran, with the command itself (from the repository's
 * policy file, or the default). "uncounted" is a command that exited 0 under a policy that
 * judges only the exit code: it passed and there is no count, which is not the same as 0 of 0.
 */
export const TestRunSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("counted"),
    command: z.string().min(1).max(TEST_COMMAND_MAX_CHARS),
    passed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("uncounted"),
    command: z.string().min(1).max(TEST_COMMAND_MAX_CHARS),
  }),
]);
export type TestRun = z.infer<typeof TestRunSchema>;

/** Whether a test run lets a proposal be accepted: every counted test passed, or the command did. */
export function testsPassed(tests: TestRun): boolean {
  return tests.kind === "uncounted" || (tests.total > 0 && tests.passed === tests.total);
}

/** A proposal's Draft PR. The test result lives on the proposal, not here. */
export const PullRequestSchema = z.strictObject({
  number: z.number().int().positive(),
  url: z.string(),
  branch: z.string(),
  status: PullRequestStatusSchema,
  /** The commit the tests ran on and that was pushed; accept merges only this commit. */
  headSha: ShaSchema,
  detail: PullRequestDetailSchema.optional(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

/** A change on its own Draft PR, with the result of its test command on `testedOn`. */
export const ProposalSchema = z.strictObject({
  /** The one line the lens shows: the fix, or "Revert 3f2a1c9 Add first-item promo". */
  summary: z.string().min(1).max(FIX_MAX_CHARS),
  pullRequest: PullRequestSchema,
  tests: TestRunSchema,
  /** The main commit the PR's tests ran on. Accept is refused once main has moved past it. */
  testedOn: ShaSchema,
  /** Revisions the engineer asked for, oldest first; fix proposals only. */
  appliedTweaks: z.array(AppliedTweakSchema).optional(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

const retestingShape = {
  proposal: ProposalSchema,
  /** Why: the incident whose merge moved main; absent when someone else pushed. */
  mergedBy: IncidentIdSchema.optional(),
};

/** The agent's fix. It always has a PR: a fix only exists once the agent submitted one. */
export const FixSlotSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("tested"), proposal: ProposalSchema }),
  z.strictObject({
    status: z.literal("revising"),
    /** The version before the revision; still the one on the PR until the revision lands. */
    proposal: ProposalSchema,
    instruction: z.string().min(1),
    via: TweakSourceSchema.optional(),
  }),
  z.strictObject({ status: z.literal("retesting"), ...retestingShape }),
  /** The re-test on a new main failed; the PR is still open and can be revised. */
  z.strictObject({ status: z.literal("failed"), proposal: ProposalSchema, reason: z.string() }),
]);
export type FixSlot = z.infer<typeof FixSlotSchema>;

/** A mechanical change the server prepares itself (git revert, tests, push): no agent. */
function preparedSlotVariants<T extends z.core.$ZodLooseShape>(extra: T) {
  return [
    z.strictObject({ ...extra, status: z.literal("preparing") }),
    z.strictObject({ ...extra, status: z.literal("tested"), proposal: ProposalSchema }),
    z.strictObject({ ...extra, status: z.literal("retesting"), ...retestingShape }),
    z.strictObject({
      ...extra,
      status: z.literal("failed"),
      reason: z.string(),
      /** Present when the PR exists, i.e. a re-test failed. */
      proposal: ProposalSchema.optional(),
    }),
  ] as const;
}

/** The revert of the commit the agent named, offered beside the fix. */
export const RevertSlotSchema = z.discriminatedUnion(
  "status",
  preparedSlotVariants({ commit: CommitRefSchema }),
);
export type RevertSlot = z.infer<typeof RevertSlotSchema>;

/** The revert of what was merged, offered when errors continued after the merge. */
export const RollbackSlotSchema = z.discriminatedUnion("status", preparedSlotVariants({}));
export type RollbackSlot = z.infer<typeof RollbackSlotSchema>;

export type Slot = FixSlot | RevertSlot | RollbackSlot;

/** What a merge put on main. */
export const MergedChangeSchema = z.strictObject({
  kind: ProposalKindSchema,
  proposal: ProposalSchema,
  mergeSha: ShaSchema,
  mergedAt: z.number(),
  acceptedBy: DeviceIdentitySchema.optional(),
});
export type MergedChange = z.infer<typeof MergedChangeSchema>;

export const QueuedStageSchema = z.strictObject({
  phase: z.literal("queued"),
  /** Orders the queue together with severity and error rate; see compareInbox. */
  queuedAt: z.number(),
});

export const DiagnosingStageSchema = z.strictObject({
  phase: z.literal("diagnosing"),
  startedAt: z.number(),
  steps: z.array(ProgressStepSchema),
});

export const ReadyStageSchema = z
  .strictObject({
    phase: z.literal("ready"),
    rootCause: z.string().min(1).max(ROOT_CAUSE_MAX_CHARS),
    fix: FixSlotSchema.optional(),
    revert: RevertSlotSchema.optional(),
    /** What just went wrong (a failed revision, a refused merge), until the next change. */
    notice: z.string().optional(),
  })
  .refine((stage) => stage.fix !== undefined || stage.revert !== undefined, {
    message: "a ready incident has a fix, a revert or both",
  });
export type ReadyStage = z.infer<typeof ReadyStageSchema>;

export const RegressedStageSchema = z.strictObject({
  phase: z.literal("regressed"),
  merged: MergedChangeSchema,
  rollback: RollbackSlotSchema,
  eventsSinceMerge: z.number().int().nonnegative(),
  notice: z.string().optional(),
});
export type RegressedStage = z.infer<typeof RegressedStageSchema>;

/** The accepted proposal and the stage to go back to on undo, a refused merge or a moved main. */
export const AcceptedSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fix"), before: ReadyStageSchema }),
  z.strictObject({ kind: z.literal("revert"), before: ReadyStageSchema }),
  z.strictObject({ kind: z.literal("rollback"), before: RegressedStageSchema }),
]);
export type Accepted = z.infer<typeof AcceptedSchema>;

export const EscalationReasonSchema = z.enum([
  /** The engineer rejected the proposals; every PR was closed. */
  "rejected",
  /** Errors continued after the merge and the engineer rolled it back. */
  "rolled_back",
  /** Errors continued after the merge and the engineer kept it. */
  "kept_after_regression",
]);
export type EscalationReason = z.infer<typeof EscalationReasonSchema>;

export const ResolvedStageSchema = z.strictObject({
  phase: z.literal("resolved"),
  merged: MergedChangeSchema,
  resolvedAt: z.number(),
});

export const EscalatedStageSchema = z.strictObject({
  phase: z.literal("escalated"),
  reason: EscalationReasonSchema,
  escalatedAt: z.number(),
  by: DeviceIdentitySchema.optional(),
  /** The change that stayed on main (kept_after_regression) or was rolled back (rolled_back). */
  merged: MergedChangeSchema.optional(),
  /** The rollback that was merged (rolled_back). */
  rollback: MergedChangeSchema.optional(),
});

export const FailedStageSchema = z.strictObject({
  phase: z.literal("failed"),
  reason: z.string(),
  failedAt: z.number(),
});

/** How an incident ended. `recent` carries it, so a closed card can say what happened. */
export const ClosedStageSchema = z.discriminatedUnion("phase", [
  ResolvedStageSchema,
  EscalatedStageSchema,
  FailedStageSchema,
]);
export type ClosedStage = z.infer<typeof ClosedStageSchema>;

export function closedAt(stage: ClosedStage): number {
  switch (stage.phase) {
    case "resolved":
      return stage.resolvedAt;
    case "escalated":
      return stage.escalatedAt;
    case "failed":
      return stage.failedAt;
  }
}

export const StageSchema = z.discriminatedUnion("phase", [
  QueuedStageSchema,
  DiagnosingStageSchema,
  ReadyStageSchema,
  z.strictObject({
    phase: z.literal("undo_window"),
    accepted: AcceptedSchema,
    undoDeadline: z.number(),
    by: DeviceIdentitySchema.optional(),
  }),
  z.strictObject({
    phase: z.literal("merging"),
    accepted: AcceptedSchema,
    by: DeviceIdentitySchema.optional(),
  }),
  z.strictObject({
    phase: z.literal("watching"),
    merged: MergedChangeSchema,
    /** The server stops watching here and resolves if errors stopped. */
    watchUntil: z.number(),
    eventsSinceMerge: z.number().int().nonnegative(),
  }),
  RegressedStageSchema,
  ResolvedStageSchema,
  EscalatedStageSchema,
  FailedStageSchema,
]);
export type Stage = z.infer<typeof StageSchema>;
export type Phase = Stage["phase"];
export type StageIn<P extends Phase> = Extract<Stage, { phase: P }>;

export const IncidentSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  service: z.string().min(1),
  /** The highest severity of the issues it covers. */
  severity: SeveritySchema,
  /** owner/name of the repository the fix goes to; main moves per repository. */
  repository: z.string().min(1),
  /** groupKey() of the alert that opened it; alerts with the same key join it. */
  groupKey: z.string().min(1),
  /** The issues it covers. The first is the one the agent diagnoses. */
  issues: z.array(IssueSchema).min(1),
  /** Errors per minute across its issues, one value a minute, newest last. */
  errorRateSeries: z.array(z.number()),
  openedAt: z.number(),
  notionIncidentPageId: z.string().optional(),
  runbook: MatchedRunbookSchema.optional(),
  main: MainRefSchema.optional(),
  /** The closed incident for the same issue this one regressed from. */
  previousIncidentId: IncidentIdSchema.optional(),
  stage: StageSchema,
});
export type Incident = z.infer<typeof IncidentSchema>;
export type IncidentIn<P extends Phase> = Incident & { stage: StageIn<P> };

export const OPEN_PHASES = [
  "queued",
  "diagnosing",
  "ready",
  "undo_window",
  "merging",
  "watching",
  "regressed",
] as const satisfies readonly Phase[];
export type OpenPhase = (typeof OPEN_PHASES)[number];
export type ClosedPhase = Exclude<Phase, OpenPhase>;

export function isOpen(incident: Incident): boolean {
  return (OPEN_PHASES as readonly Phase[]).includes(incident.stage.phase);
}
