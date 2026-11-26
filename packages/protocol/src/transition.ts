import type {
  Diagnosis,
  Incident,
  IncidentIn,
  Phase,
  ProgressStep,
  PullRequestStatus,
  TweakSource,
} from "./incident";

export const HOLD_TO_ACCEPT_MS = 2000;
export const UNDO_WINDOW_MS = 3000;

export type IncidentEvent =
  | { type: "progress"; step: ProgressStep }
  | { type: "diagnosed"; diagnosis: Diagnosis }
  | { type: "agent_failed"; reason: string }
  | { type: "tweak_requested"; instruction: string; via: TweakSource }
  | { type: "tweak_applied"; diagnosis: Diagnosis; at: number }
  | { type: "tweak_failed"; reason: string }
  | { type: "accept"; at: number }
  | { type: "undo" }
  | { type: "undo_window_elapsed" }
  | { type: "executed"; at: number; pullRequestStatus: PullRequestStatus }
  | { type: "execute_failed"; reason: string }
  | { type: "reject"; at: number }
  | { type: "runbook_step_checked"; stepIndex: number; checked: boolean }
  | { type: "annotated"; errorRateSeries?: number[]; notionIncidentPageId?: string };

export type IncidentEventType = IncidentEvent["type"];
export type IncidentEventOf<T extends IncidentEventType> = Extract<IncidentEvent, { type: T }>;

export type TransitionResult =
  | { ok: true; incident: Incident }
  | {
      ok: false;
      error: { code: "illegal_transition"; phase: Phase; event: IncidentEventType };
    };

// A handler returns null when the event is accepted by the phase but its payload is not applicable.
type Handlers<P extends Phase> = {
  [T in IncidentEventType]?: (
    incident: IncidentIn<P>,
    event: IncidentEventOf<T>,
  ) => Incident | null;
};

type WithDiagnosis = Extract<Incident, { diagnosis: Diagnosis }>;

function common(incident: Incident) {
  const {
    incidentId,
    service,
    severity,
    sentryIssueUrl,
    errorRateSeries,
    openedAt,
    notionIncidentPageId,
  } = incident;
  return {
    incidentId,
    service,
    severity,
    sentryIssueUrl,
    errorRateSeries,
    openedAt,
    ...(notionIncidentPageId === undefined ? {} : { notionIncidentPageId }),
  };
}

/** The common fields, the diagnosis and the applied tweaks, which every diagnosed phase carries on. */
function diagnosed(incident: WithDiagnosis, diagnosis: Diagnosis = incident.diagnosis) {
  const { appliedTweaks } = incident;
  return {
    ...common(incident),
    diagnosis,
    ...(appliedTweaks === undefined ? {} : { appliedTweaks }),
  };
}

function toReady(incident: WithDiagnosis, notice?: string): Incident {
  return {
    ...diagnosed(incident),
    phase: "ready",
    ...(notice === undefined ? {} : { notice }),
  };
}

function withPullRequestStatus(diagnosis: Diagnosis, status: PullRequestStatus): Diagnosis {
  return { ...diagnosis, pullRequest: { ...diagnosis.pullRequest, status } };
}

// Late data from the incident log and metrics; legal until the incident closes.
function annotated(
  incident: Incident,
  { errorRateSeries, notionIncidentPageId }: IncidentEventOf<"annotated">,
): Incident {
  return {
    ...incident,
    ...(errorRateSeries === undefined ? {} : { errorRateSeries }),
    ...(notionIncidentPageId === undefined ? {} : { notionIncidentPageId }),
  };
}

const table: { [P in Phase]: Handlers<P> } = {
  triaging: {
    annotated,
    progress: (incident, { step }) => {
      const exists = incident.steps.some((s) => s.id === step.id);
      const steps = exists
        ? incident.steps.map((s) => (s.id === step.id ? step : s))
        : [...incident.steps, step];
      return { ...incident, steps };
    },
    diagnosed: (incident, { diagnosis }) => ({ ...common(incident), phase: "ready", diagnosis }),
    agent_failed: (incident, { reason }) => ({ ...common(incident), phase: "failed", reason }),
  },
  ready: {
    annotated,
    tweak_requested: (incident, { instruction, via }) => ({
      ...diagnosed(incident),
      phase: "tweaking",
      instruction,
      via,
    }),
    accept: (incident, { at }) => ({
      ...diagnosed(incident),
      phase: "undo_window",
      undoDeadline: at + UNDO_WINDOW_MS,
    }),
    reject: (incident, { at }) => ({
      ...diagnosed(incident, withPullRequestStatus(incident.diagnosis, "CLOSED")),
      phase: "escalated",
      escalatedAt: at,
    }),
    runbook_step_checked: (incident, { stepIndex, checked }) => {
      const runbook = incident.diagnosis.matchedRunbook;
      if (!runbook || !Number.isInteger(stepIndex) || stepIndex < 0) return null;
      if (stepIndex >= runbook.steps.length) return null;
      const others = runbook.checkedSteps.filter((i) => i !== stepIndex);
      const checkedSteps = checked ? [...others, stepIndex].sort((a, b) => a - b) : others;
      return {
        ...incident,
        diagnosis: { ...incident.diagnosis, matchedRunbook: { ...runbook, checkedSteps } },
      };
    },
  },
  tweaking: {
    annotated,
    tweak_applied: (incident, { diagnosis, at }) => {
      const { instruction, via } = incident;
      const tweak = { instruction, ...(via === undefined ? {} : { via }), appliedAt: at };
      return {
        ...diagnosed(incident, diagnosis),
        phase: "ready",
        appliedTweaks: [...(incident.appliedTweaks ?? []), tweak],
      };
    },
    tweak_failed: (incident, { reason }) => toReady(incident, reason),
  },
  undo_window: {
    annotated,
    undo: (incident) => toReady(incident),
    undo_window_elapsed: (incident) => ({ ...diagnosed(incident), phase: "executing" }),
  },
  executing: {
    annotated,
    executed: (incident, { at, pullRequestStatus }) => ({
      ...diagnosed(incident, withPullRequestStatus(incident.diagnosis, pullRequestStatus)),
      phase: "resolved",
      resolvedAt: at,
    }),
    execute_failed: (incident, { reason }) => toReady(incident, reason),
  },
  resolved: {},
  escalated: {},
  failed: {},
};

type AnyHandler = (incident: Incident, event: IncidentEvent) => Incident | null;

export function transition(incident: Incident, event: IncidentEvent): TransitionResult {
  // TypeScript cannot correlate the phase and event unions through the index, so the lookup is widened.
  const handler = (table[incident.phase] as Partial<Record<IncidentEventType, AnyHandler>>)[
    event.type
  ];
  const next = handler ? handler(incident, event) : null;
  if (next === null) {
    return {
      ok: false,
      error: { code: "illegal_transition", phase: incident.phase, event: event.type },
    };
  }
  return { ok: true, incident: next };
}
