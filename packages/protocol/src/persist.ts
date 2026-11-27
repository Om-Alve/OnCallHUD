import { z } from "zod";
import {
  AlertFactsSchema,
  EscalationReasonSchema,
  type Incident,
  IncidentIdSchema,
  IncidentSchema,
  isOpen,
  ProposalKindSchema,
  ProposalSchema,
  ShaSchema,
} from "./incident";
import { RecentIncidentSchema } from "./messages";

/** What the server keeps about an open incident that the incident itself does not carry. */
export const IncidentNotesSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  /** The agent's one-line cause. The stage drops it after the accept; the post-mortem needs it. */
  rootCause: z.string().min(1).optional(),
  /** The incident's chat thread on each channel, in the server's channel order; null where none. */
  threads: z.array(z.string().min(1).nullable()).optional(),
});
export type IncidentNotes = z.infer<typeof IncidentNotesSchema>;

/**
 * A branch the workshop pushed for an incident, recorded before each push so that a push the
 * server never heard the end of can be told from someone else's, and nothing it created is lost.
 */
export const BranchRecordSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  kind: ProposalKindSchema,
  branch: z.string().min(1),
  /** The commit about to be pushed there, recorded after its tests passed. */
  headSha: ShaSchema,
  /** For a push to an open PR (a revision, a re-test): the proposal once that commit is on it. */
  proposal: ProposalSchema.optional(),
});
export type BranchRecord = z.infer<typeof BranchRecordSchema>;

/** The closed incident an issue last belonged to, for a repeat's previousIncidentId. */
export const ClosedIssueSchema = z.strictObject({
  issueId: z.string().min(1),
  incidentId: IncidentIdSchema,
});
export type ClosedIssue = z.infer<typeof ClosedIssueSchema>;

/**
 * Something closing an incident owes the world: its last chat message (the resolved note, the
 * page to the backup), the post-mortem, the needs-human mark. Kept until done, so a close the
 * process did not outlive is finished at the next start.
 */
export const OwedEffectSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("chat"),
    incidentId: IncidentIdSchema,
    audience: z.enum(["incidents", "incidents+status"]),
    text: z.string().min(1),
    /** The incident's thread on each channel when the message was owed; null where none. */
    threads: z.array(z.string().min(1).nullable()),
  }),
  z.strictObject({
    kind: z.literal("post_mortem"),
    incident: IncidentSchema,
    mttrMs: z.number().nonnegative(),
    watchMs: z.number().nonnegative(),
    firstSeenAt: z.number().optional(),
    rootCause: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal("needs_human"),
    incident: IncidentSchema,
    reason: z.union([EscalationReasonSchema, z.literal("agent_failed")]),
    rootCause: z.string().min(1).optional(),
  }),
]);
export type OwedEffect = z.infer<typeof OwedEffectSchema>;

const v2Shape = {
  nextIncidentNumber: z.number().int().positive(),
  /** Open incidents only, as last transitioned, not yet passed through restoreAfterRestart. */
  incidents: z.array(IncidentSchema),
  /** One entry per issue of an open incident: what the agent needs to start on it. */
  alerts: z.array(AlertFactsSchema),
  recent: z.array(RecentIncidentSchema),
};

function openIncidentsHaveAlerts(
  state: { incidents: Incident[]; alerts: { issueId: string }[] },
  context: z.RefinementCtx,
): void {
  const issueIds = new Set(state.alerts.map((alert) => alert.issueId));
  for (const incident of state.incidents) {
    if (!isOpen(incident)) {
      context.addIssue({ code: "custom", message: `${incident.incidentId} is closed` });
    }
    const primary = incident.issues[0]?.issueId;
    if (primary !== undefined && !issueIds.has(primary)) {
      context.addIssue({
        code: "custom",
        message: `${incident.incidentId} has no stored alert for issue ${primary}`,
      });
    }
  }
}

/**
 * The server's state file (`.data/state.json` or STATE_FILE), rewritten atomically after every
 * change. It holds the open incidents and the alerts behind their issues, so a restart can show
 * them again and restart their work; closed incidents survive as `recent` and `closedIssues`,
 * and their branches until they are deleted.
 */
export const PersistedStateSchema = z
  .strictObject({
    version: z.literal(3),
    ...v2Shape,
    /** One entry per open incident that has notes. */
    notes: z.array(IncidentNotesSchema),
    /** Newest first, at most CLOSED_ISSUES_LIMIT. */
    closedIssues: z.array(ClosedIssueSchema),
    /** One entry per branch, of open incidents and of closed ones whose branches remain. */
    branches: z.array(BranchRecordSchema),
    owed: z.array(OwedEffectSchema),
  })
  .superRefine(openIncidentsHaveAlerts);
export type PersistedState = z.infer<typeof PersistedStateSchema>;

export const CLOSED_ISSUES_LIMIT = 200;

/** The file before the server kept notes, closed issues and branches. */
const StateV2Schema = z
  .strictObject({ version: z.literal(2), ...v2Shape })
  .superRefine(openIncidentsHaveAlerts);

/** The file before multiple incidents: only the counter. */
const StateV1Schema = z.strictObject({ nextIncidentNumber: z.number().int().positive() });

export type ParsedState = { ok: true; state: PersistedState } | { ok: false; error: string };

/**
 * Reads the state file's JSON. A version 2 file keeps its incidents and has no notes, closed
 * issues or branches; a version 1 file keeps its counter and has no incidents.
 */
export function parsePersistedState(input: unknown): ParsedState {
  const later = { notes: [], closedIssues: [], branches: [], owed: [] };
  const v1 = StateV1Schema.safeParse(input);
  if (v1.success) {
    return {
      ok: true,
      state: {
        version: 3,
        nextIncidentNumber: v1.data.nextIncidentNumber,
        incidents: [],
        alerts: [],
        recent: [],
        ...later,
      },
    };
  }
  const isV2 =
    typeof input === "object" && input !== null && "version" in input && input.version === 2;
  if (isV2) {
    const v2 = StateV2Schema.safeParse(input);
    return v2.success
      ? { ok: true, state: { ...v2.data, version: 3, ...later } }
      : { ok: false, error: z.prettifyError(v2.error) };
  }
  const result = PersistedStateSchema.safeParse(input);
  return result.success
    ? { ok: true, state: result.data }
    : { ok: false, error: z.prettifyError(result.error) };
}

/** The alerts worth keeping: those behind an issue of an open incident. */
export function alertsToKeep<A extends { issueId: string }>(
  alerts: readonly A[],
  incidents: readonly Incident[],
): A[] {
  const wanted = new Set(
    incidents.filter(isOpen).flatMap((incident) => incident.issues.map((issue) => issue.issueId)),
  );
  return alerts.filter((alert) => wanted.has(alert.issueId));
}
