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

export const PullRequestSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  branch: z.string(),
  testsPassed: z.number().int().nonnegative(),
  testsTotal: z.number().int().nonnegative(),
  status: PullRequestStatusSchema,
  /** The commit the agent ran the tests on and pushed; accept merges only this commit. */
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  detail: PullRequestDetailSchema.optional(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

export const MatchedRunbookSchema = z.object({
  title: z.string(),
  notionPageId: z.string(),
  steps: z.array(z.string()),
  checkedSteps: z.array(z.number().int().nonnegative()),
});
export type MatchedRunbook = z.infer<typeof MatchedRunbookSchema>;

export const DiagnosisSchema = z.object({
  rootCauseOneLiner: z.string().min(1).max(ROOT_CAUSE_MAX_CHARS),
  proposedFixOneLiner: z.string().min(1).max(FIX_MAX_CHARS),
  pullRequest: PullRequestSchema,
  matchedRunbook: MatchedRunbookSchema.optional(),
});
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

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

const commonShape = {
  incidentId: z.string().min(1),
  service: z.string().min(1),
  severity: z.enum(["P1", "P2"]),
  sentryIssueUrl: z.string(),
  errorRateSeries: z.array(z.number()),
  openedAt: z.number(),
  notionIncidentPageId: z.string().optional(),
};

// Every phase that holds a diagnosis also carries the tweaks applied to it so far.
const diagnosedShape = {
  ...commonShape,
  diagnosis: DiagnosisSchema,
  appliedTweaks: z.array(AppliedTweakSchema).optional(),
};

// Strict objects reject fields that belong to another phase, e.g. a triaging incident with a diagnosis.
export const IncidentSchema = z.discriminatedUnion("phase", [
  z.strictObject({
    ...commonShape,
    phase: z.literal("triaging"),
    steps: z.array(ProgressStepSchema),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("ready"),
    notice: z.string().optional(),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("tweaking"),
    instruction: z.string().min(1),
    via: TweakSourceSchema.optional(),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("undo_window"),
    undoDeadline: z.number(),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("executing"),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("resolved"),
    resolvedAt: z.number(),
  }),
  z.strictObject({
    ...diagnosedShape,
    phase: z.literal("escalated"),
    escalatedAt: z.number(),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("failed"),
    reason: z.string(),
  }),
]);
export type Incident = z.infer<typeof IncidentSchema>;
export type Phase = Incident["phase"];
export type IncidentIn<P extends Phase> = Extract<Incident, { phase: P }>;
