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

export const PullRequestSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  branch: z.string(),
  testsPassed: z.number().int().nonnegative(),
  testsTotal: z.number().int().nonnegative(),
  status: PullRequestStatusSchema,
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

const commonShape = {
  incidentId: z.string().min(1),
  service: z.string().min(1),
  severity: z.enum(["P1", "P2"]),
  sentryIssueUrl: z.string(),
  errorRateSeries: z.array(z.number()),
  openedAt: z.number(),
  slackThreadTs: z.string().optional(),
  notionIncidentPageId: z.string().optional(),
};

// Strict objects reject fields that belong to another phase, e.g. a triaging incident with a diagnosis.
export const IncidentSchema = z.discriminatedUnion("phase", [
  z.strictObject({
    ...commonShape,
    phase: z.literal("triaging"),
    steps: z.array(ProgressStepSchema),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("ready"),
    diagnosis: DiagnosisSchema,
    notice: z.string().optional(),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("tweaking"),
    diagnosis: DiagnosisSchema,
    instruction: z.string().min(1),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("undo_window"),
    diagnosis: DiagnosisSchema,
    undoDeadline: z.number(),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("executing"),
    diagnosis: DiagnosisSchema,
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("resolved"),
    diagnosis: DiagnosisSchema,
    resolvedAt: z.number(),
  }),
  z.strictObject({
    ...commonShape,
    phase: z.literal("escalated"),
    diagnosis: DiagnosisSchema,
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
