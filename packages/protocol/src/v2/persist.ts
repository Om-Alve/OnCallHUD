import { z } from "zod";
import { AlertFactsSchema, type Incident, IncidentSchema, isOpen } from "./incident";
import { RecentIncidentSchema } from "./messages";

/**
 * The server's state file (`.data/state.json` or STATE_FILE), rewritten atomically after every
 * transition. It holds the open incidents and the alerts behind their issues, so a restart can
 * show them again and restart their agents; closed incidents survive only as `recent`.
 */
export const PersistedStateSchema = z
  .strictObject({
    version: z.literal(2),
    nextIncidentNumber: z.number().int().positive(),
    /** Open incidents only, as last transitioned, not yet passed through restoreAfterRestart. */
    incidents: z.array(IncidentSchema),
    /** One entry per issue of an open incident: what the agent needs to start on it. */
    alerts: z.array(AlertFactsSchema),
    recent: z.array(RecentIncidentSchema),
  })
  .superRefine((state, context) => {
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
  });
export type PersistedState = z.infer<typeof PersistedStateSchema>;

/** The file before multiple incidents: only the counter. */
const StateV1Schema = z.strictObject({ nextIncidentNumber: z.number().int().positive() });

export type ParsedState = { ok: true; state: PersistedState } | { ok: false; error: string };

/** Reads the state file's JSON. A version 1 file keeps its counter and has no incidents. */
export function parsePersistedState(input: unknown): ParsedState {
  const v1 = StateV1Schema.safeParse(input);
  if (v1.success) {
    return {
      ok: true,
      state: {
        version: 2,
        nextIncidentNumber: v1.data.nextIncidentNumber,
        incidents: [],
        alerts: [],
        recent: [],
      },
    };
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
