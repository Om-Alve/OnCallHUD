import { type Acceptability, acceptable } from "./accept";
import {
  type CommitRef,
  type DeviceIdentity,
  type Incident,
  type IncidentIn,
  type Issue,
  type MainRef,
  type MatchedRunbook,
  type MergedChange,
  type Phase,
  type ProgressStep,
  type Proposal,
  type ProposalKind,
  type ReadyStage,
  type RegressedStage,
  type RevertSlot,
  type RollbackSlot,
  type Slot,
  type Stage,
  type StageIn,
  severityOf,
  type TweakSource,
} from "./incident";

export const HOLD_TO_ACCEPT_MS = 2000;
export const UNDO_WINDOW_MS = 3000;

export type IncidentEvent =
  /** A slot under the agent limit came free (queued → diagnosing). */
  | { type: "agent_started"; at: number }
  | { type: "progress"; step: ProgressStep }
  /** The agent finished: a tested fix, the commit it blames, or both. */
  | { type: "diagnosed"; rootCause: string; fix?: Proposal; suspectCommit?: CommitRef }
  | { type: "agent_failed"; reason: string; at: number }
  /** A revert or rollback was prepared, a revision landed, or a re-test passed. */
  | { type: "proposal_ready"; proposal: ProposalKind; value: Proposal; at: number }
  | { type: "proposal_failed"; proposal: ProposalKind; reason: string; at: number }
  /**
   * The proposal's PR holds a commit the workshop recorded as tested just before it pushed it,
   * and the server never saved the result (it stopped in between). `value` is what the slot
   * would have held; `notice` replaces the stage's notice when given.
   */
  | { type: "proposal_recovered"; proposal: ProposalKind; value: Proposal; notice?: string }
  | { type: "revise_requested"; instruction: string; via: TweakSource }
  /** Main of this incident's repository moved: another incident merged, or someone pushed. */
  | { type: "main_moved"; main: MainRef }
  | {
      type: "accept";
      proposal: ProposalKind;
      /** The head the lens showed; accept is refused if the PR has moved on since. */
      headSha: string;
      at: number;
      by?: DeviceIdentity;
    }
  | { type: "undo" }
  | { type: "undo_window_elapsed" }
  /** `watchUntil` is ignored for a rollback, which escalates instead of being watched. */
  | { type: "merged"; at: number; mergeSha: string; watchUntil: number }
  | { type: "merge_failed"; reason: string }
  | { type: "reject"; at: number; by?: DeviceIdentity }
  | { type: "watch_progress"; eventsSinceMerge: number }
  | { type: "watch_passed"; at: number }
  | { type: "errors_continued"; at: number; eventsSinceMerge: number }
  /** A known issue happened again; the counts are absolute, so a repeat is harmless. */
  | { type: "issue_seen"; issueId: string; events: number; lastSeenAt: number }
  /** A new issue with this incident's group key. */
  | { type: "issue_joined"; issue: Issue }
  | { type: "runbook_step_checked"; stepIndex: number; checked: boolean }
  | {
      type: "annotated";
      errorRateSeries?: number[];
      notionIncidentPageId?: string;
      runbook?: MatchedRunbook;
    };

export type IncidentEventType = IncidentEvent["type"];
export type IncidentEventOf<T extends IncidentEventType> = Extract<IncidentEvent, { type: T }>;

export type TransitionError =
  | { code: "illegal_transition"; phase: Phase; event: IncidentEventType }
  /** An accept the phase takes, refused for the reason the lens shows. */
  | { code: "not_acceptable"; phase: Phase; event: "accept"; reason: string };

export type TransitionResult =
  | { ok: true; incident: Incident }
  | { ok: false; error: TransitionError };

// A handler returns null when its phase takes the event but the payload does not apply, and a
// string when an accept is refused with that reason.
type Handler<P extends Phase, T extends IncidentEventType> = (
  incident: IncidentIn<P>,
  event: IncidentEventOf<T>,
) => Incident | null | { refused: string };

type Handlers<P extends Phase> = { [T in IncidentEventType]?: Handler<P, T> };

function withStage(incident: Incident, stage: Stage): Incident {
  return { ...incident, stage };
}

// --- Slots ---------------------------------------------------------------------------------

function toRetesting<S extends Slot>(slot: S, proposal: Proposal, main: MainRef): S {
  return {
    ...("commit" in slot ? { commit: slot.commit } : {}),
    status: "retesting",
    proposal,
    ...(main.mergedBy === undefined ? {} : { mergedBy: main.mergedBy }),
  } as S;
}

/** A slot whose proposal was tested on an older main than the one the incident knows re-tests. */
function settle<S extends Slot>(slot: S, main: MainRef | undefined): S {
  if (slot.status !== "tested" || main === undefined) return slot;
  if (slot.proposal.testedOn === main.sha) return slot;
  return toRetesting(slot, slot.proposal, main);
}

/** After main moved: every tested or re-testing proposal not tested on the new main re-tests. */
function restale<S extends Slot>(slot: S, main: MainRef): S {
  if (slot.status !== "tested" && slot.status !== "retesting") return slot;
  if (slot.proposal.testedOn === main.sha) return slot;
  return toRetesting(slot, slot.proposal, main);
}

function tested<S extends RevertSlot | RollbackSlot>(slot: S, value: Proposal): S {
  const commit = "commit" in slot ? { commit: slot.commit } : {};
  return { ...commit, status: "tested", proposal: value } as S;
}

function failed<S extends RevertSlot | RollbackSlot>(
  slot: S,
  reason: string,
  proposal?: Proposal,
): S {
  const commit = "commit" in slot ? { commit: slot.commit } : {};
  return { ...commit, status: "failed", reason, ...(proposal ? { proposal } : {}) } as S;
}

// --- Ready and regressed stages -----------------------------------------------------------

function withoutNotice<S extends ReadyStage | RegressedStage>(stage: S): S {
  const { notice: _notice, ...rest } = stage;
  return rest as S;
}

function withNotice<S extends ReadyStage | RegressedStage>(stage: S, notice?: string): S {
  return notice === undefined ? withoutNotice(stage) : { ...stage, notice };
}

/** Nothing left to accept, revise or wait for: only a person can help. */
function deadEnd(stage: ReadyStage): string | null {
  if (stage.fix !== undefined) return null;
  if (stage.revert === undefined || stage.revert.status !== "failed") return null;
  return `Revert failed: ${stage.revert.reason}`;
}

function readyMainMoved(stage: ReadyStage, main: MainRef): ReadyStage {
  return {
    ...stage,
    ...(stage.fix ? { fix: restale(stage.fix, main) } : {}),
    ...(stage.revert ? { revert: restale(stage.revert, main) } : {}),
  };
}

function regressedMainMoved(stage: RegressedStage, main: MainRef): RegressedStage {
  return { ...stage, rollback: restale(stage.rollback, main) };
}

type StageResult<S> = S | null | { failed: string };

function readyProposalReady(
  stage: ReadyStage,
  event: IncidentEventOf<"proposal_ready">,
  main: MainRef | undefined,
): StageResult<ReadyStage> {
  if (event.proposal === "fix") {
    const fix = stage.fix;
    if (fix?.status === "revising") {
      const tweak = {
        instruction: fix.instruction,
        ...(fix.via === undefined ? {} : { via: fix.via }),
        appliedAt: event.at,
      };
      const appliedTweaks = [...(fix.proposal.appliedTweaks ?? []), tweak];
      const proposal = { ...event.value, appliedTweaks };
      return withoutNotice({ ...stage, fix: settle({ status: "tested", proposal }, main) });
    }
    if (fix?.status === "retesting") {
      const appliedTweaks = fix.proposal.appliedTweaks;
      const proposal = appliedTweaks ? { ...event.value, appliedTweaks } : event.value;
      return { ...stage, fix: settle({ status: "tested", proposal }, main) };
    }
    return null;
  }
  if (event.proposal === "revert") {
    const revert = stage.revert;
    if (revert?.status !== "preparing" && revert?.status !== "retesting") return null;
    return { ...stage, revert: settle(tested(revert, event.value), main) };
  }
  return null;
}

function readyProposalFailed(
  stage: ReadyStage,
  event: IncidentEventOf<"proposal_failed">,
): StageResult<ReadyStage> {
  let next: ReadyStage;
  if (event.proposal === "fix") {
    const fix = stage.fix;
    if (fix?.status === "revising") {
      // The PR still holds the version before the revision, so that version stays acceptable.
      const notice = `Revision failed: ${event.reason}`;
      return { ...stage, fix: { status: "tested", proposal: fix.proposal }, notice };
    }
    if (fix?.status !== "retesting") return null;
    next = { ...stage, fix: { status: "failed", proposal: fix.proposal, reason: event.reason } };
  } else if (event.proposal === "revert") {
    const revert = stage.revert;
    if (revert?.status === "preparing") next = { ...stage, revert: failed(revert, event.reason) };
    else if (revert?.status === "retesting") {
      next = { ...stage, revert: failed(revert, event.reason, revert.proposal) };
    } else return null;
  } else return null;
  const dead = deadEnd(next);
  return dead === null ? next : { failed: dead };
}

function regressedProposalReady(
  stage: RegressedStage,
  event: IncidentEventOf<"proposal_ready">,
  main: MainRef | undefined,
): StageResult<RegressedStage> {
  const rollback = stage.rollback;
  if (event.proposal !== "rollback") return null;
  if (rollback.status !== "preparing" && rollback.status !== "retesting") return null;
  return { ...stage, rollback: settle(tested(rollback, event.value), main) };
}

function regressedProposalFailed(
  stage: RegressedStage,
  event: IncidentEventOf<"proposal_failed">,
): StageResult<RegressedStage> {
  const rollback = stage.rollback;
  if (event.proposal !== "rollback") return null;
  if (rollback.status === "preparing")
    return { ...stage, rollback: failed(rollback, event.reason) };
  if (rollback.status === "retesting") {
    return { ...stage, rollback: failed(rollback, event.reason, rollback.proposal) };
  }
  return null;
}

/** The slot that holds `value`'s PR, now tested at `value`; null when no slot holds that PR. */
function recovered<S extends Slot>(
  slot: S | undefined,
  value: Proposal,
  main: MainRef | undefined,
): S | null {
  if (slot === undefined || !("proposal" in slot) || slot.proposal === undefined) return null;
  if (slot.proposal.pullRequest.number !== value.pullRequest.number) return null;
  const commit = "commit" in slot ? { commit: slot.commit } : {};
  return settle({ ...commit, status: "tested", proposal: value } as S, main);
}

function readyProposalRecovered(
  stage: ReadyStage,
  event: IncidentEventOf<"proposal_recovered">,
  main: MainRef | undefined,
): ReadyStage | null {
  let next: ReadyStage;
  if (event.proposal === "fix") {
    const fix = recovered(stage.fix, event.value, main);
    if (fix === null) return null;
    next = { ...stage, fix };
  } else if (event.proposal === "revert") {
    const revert = recovered(stage.revert, event.value, main);
    if (revert === null) return null;
    next = { ...stage, revert };
  } else return null;
  return withNotice(next, event.notice ?? stage.notice);
}

function regressedProposalRecovered(
  stage: RegressedStage,
  event: IncidentEventOf<"proposal_recovered">,
  main: MainRef | undefined,
): RegressedStage | null {
  if (event.proposal !== "rollback") return null;
  const rollback = recovered(stage.rollback, event.value, main);
  if (rollback === null) return null;
  return withNotice({ ...stage, rollback }, event.notice ?? stage.notice);
}

function applyStageResult(
  incident: Incident,
  result: StageResult<ReadyStage | RegressedStage>,
  at: number,
): Incident | null {
  if (result === null) return null;
  if ("failed" in result) {
    return withStage(incident, { phase: "failed", reason: result.failed, failedAt: at });
  }
  return withStage(incident, result);
}

// --- Accept, merge and watch --------------------------------------------------------------

function accept(
  incident: IncidentIn<"ready"> | IncidentIn<"regressed">,
  event: IncidentEventOf<"accept">,
): Incident | { refused: string } {
  const verdict: Acceptability = acceptable(incident, event.proposal);
  if (!verdict.ok) return { refused: verdict.reason };
  if (verdict.proposal.pullRequest.headSha !== event.headSha) {
    return { refused: "The PR changed since the lens showed it" };
  }
  const before = withoutNotice(incident.stage);
  const accepted =
    before.phase === "regressed"
      ? { kind: "rollback" as const, before }
      : { kind: event.proposal as "fix" | "revert", before };
  return withStage(incident, {
    phase: "undo_window",
    accepted,
    undoDeadline: event.at + UNDO_WINDOW_MS,
    ...(event.by === undefined ? {} : { by: event.by }),
  });
}

/** The proposal an undo window or merge is about; acceptable() guaranteed it was tested. */
export function acceptedProposal(stage: StageIn<"undo_window"> | StageIn<"merging">): Proposal {
  const { accepted } = stage;
  const slot =
    accepted.kind === "rollback"
      ? accepted.before.rollback
      : accepted.kind === "fix"
        ? accepted.before.fix
        : accepted.before.revert;
  if (slot === undefined || !("proposal" in slot) || slot.proposal === undefined) {
    throw new Error(`accepted ${accepted.kind} has no proposal`);
  }
  return slot.proposal;
}

function merged(
  incident: IncidentIn<"merging">,
  event: IncidentEventOf<"merged">,
): Incident | null {
  const stage = incident.stage;
  const proposal = acceptedProposal(stage);
  const change: MergedChange = {
    kind: stage.accepted.kind,
    proposal: { ...proposal, pullRequest: { ...proposal.pullRequest, status: "MERGED" } },
    mergeSha: event.mergeSha,
    mergedAt: event.at,
    ...(stage.by === undefined ? {} : { acceptedBy: stage.by }),
  };
  if (stage.accepted.kind === "rollback") {
    return withStage(incident, {
      phase: "escalated",
      reason: "rolled_back",
      escalatedAt: event.at,
      ...(stage.by === undefined ? {} : { by: stage.by }),
      merged: stage.accepted.before.merged,
      rollback: change,
    });
  }
  return withStage(incident, {
    phase: "watching",
    merged: change,
    watchUntil: event.watchUntil,
    eventsSinceMerge: 0,
  });
}

/** Back to the stage before the accept, e.g. after an undo or a refused merge. */
function back(incident: IncidentIn<"undo_window"> | IncidentIn<"merging">, notice?: string) {
  return withStage(incident, withNotice(incident.stage.accepted.before, notice));
}

/** Applies a change for the stage underneath an accept, keeping the accept when it still holds. */
function underAccept(
  incident: IncidentIn<"undo_window"> | IncidentIn<"merging">,
  change: (before: ReadyStage | RegressedStage) => StageResult<ReadyStage | RegressedStage>,
): Incident | null {
  const stage = incident.stage;
  const result = change(stage.accepted.before);
  if (result === null || "failed" in result) return null;
  const accepted = { ...stage.accepted, before: result } as typeof stage.accepted;
  return withStage(incident, { ...stage, accepted });
}

// --- Events every open phase takes --------------------------------------------------------

function annotated(incident: Incident, event: IncidentEventOf<"annotated">): Incident {
  const { errorRateSeries, notionIncidentPageId, runbook } = event;
  return {
    ...incident,
    ...(errorRateSeries === undefined ? {} : { errorRateSeries }),
    ...(notionIncidentPageId === undefined ? {} : { notionIncidentPageId }),
    ...(runbook === undefined ? {} : { runbook }),
  };
}

function issueSeen(incident: Incident, event: IncidentEventOf<"issue_seen">): Incident | null {
  if (!incident.issues.some((issue) => issue.issueId === event.issueId)) return null;
  if (!Number.isInteger(event.events) || event.events < 1) return null;
  const issues = incident.issues.map((issue) =>
    issue.issueId === event.issueId
      ? {
          ...issue,
          events: Math.max(issue.events, event.events),
          lastSeenAt: Math.max(issue.lastSeenAt, event.lastSeenAt),
        }
      : issue,
  );
  return { ...incident, issues };
}

function issueJoined(
  incident: Incident,
  { issue }: IncidentEventOf<"issue_joined">,
): Incident | null {
  if (incident.issues.some((known) => known.issueId === issue.issueId)) return null;
  const severity = incident.severity === "P1" ? "P1" : severityOf(issue.level);
  return { ...incident, severity, issues: [...incident.issues, issue] };
}

function runbookStepChecked(
  incident: Incident,
  { stepIndex, checked }: IncidentEventOf<"runbook_step_checked">,
): Incident | null {
  const runbook = incident.runbook;
  if (!runbook || !Number.isInteger(stepIndex) || stepIndex < 0) return null;
  if (stepIndex >= runbook.steps.length) return null;
  const others = runbook.checkedSteps.filter((i) => i !== stepIndex);
  const checkedSteps = checked ? [...others, stepIndex].sort((a, b) => a - b) : others;
  return { ...incident, runbook: { ...runbook, checkedSteps } };
}

/** Records the new main; each phase's own main_moved handler then re-tests what it holds. */
function recordMain(incident: Incident, main: MainRef): Incident {
  return { ...incident, main };
}

const everyOpenPhase = {
  annotated,
  issue_seen: issueSeen,
  issue_joined: issueJoined,
  runbook_step_checked: runbookStepChecked,
  main_moved: (incident: Incident, { main }: IncidentEventOf<"main_moved">) =>
    recordMain(incident, main),
};

// --- The table ----------------------------------------------------------------------------

const MAIN_MOVED_NOTICE = "Main moved before the merge · re-testing";

const table: { [P in Phase]: Handlers<P> } = {
  queued: {
    ...everyOpenPhase,
    agent_started: (incident, { at }) =>
      withStage(incident, { phase: "diagnosing", startedAt: at, steps: [] }),
  },
  diagnosing: {
    ...everyOpenPhase,
    progress: (incident, { step }) => {
      const steps = incident.stage.steps.some((s) => s.id === step.id)
        ? incident.stage.steps.map((s) => (s.id === step.id ? step : s))
        : [...incident.stage.steps, step];
      return withStage(incident, { ...incident.stage, steps });
    },
    diagnosed: (incident, { rootCause, fix, suspectCommit }) => {
      if (fix === undefined && suspectCommit === undefined) return null;
      return withStage(incident, {
        phase: "ready",
        rootCause,
        ...(fix === undefined
          ? {}
          : { fix: settle({ status: "tested", proposal: fix }, incident.main) }),
        ...(suspectCommit === undefined
          ? {}
          : { revert: { status: "preparing", commit: suspectCommit } }),
      });
    },
    agent_failed: (incident, { reason, at }) =>
      withStage(incident, { phase: "failed", reason, failedAt: at }),
  },
  ready: {
    ...everyOpenPhase,
    main_moved: (incident, { main }) =>
      withStage(recordMain(incident, main), readyMainMoved(incident.stage, main)),
    proposal_ready: (incident, event) =>
      applyStageResult(
        incident,
        readyProposalReady(incident.stage, event, incident.main),
        event.at,
      ),
    proposal_failed: (incident, event) =>
      applyStageResult(incident, readyProposalFailed(incident.stage, event), event.at),
    proposal_recovered: (incident, event) => {
      const stage = readyProposalRecovered(incident.stage, event, incident.main);
      return stage && withStage(incident, stage);
    },
    revise_requested: (incident, { instruction, via }) => {
      const fix = incident.stage.fix;
      if (fix?.status !== "tested" && fix?.status !== "failed") return null;
      const revising = { status: "revising" as const, proposal: fix.proposal, instruction, via };
      return withStage(incident, withoutNotice({ ...incident.stage, fix: revising }));
    },
    accept,
    reject: (incident, { at, by }) =>
      withStage(incident, {
        phase: "escalated",
        reason: "rejected",
        escalatedAt: at,
        ...(by === undefined ? {} : { by }),
      }),
  },
  undo_window: {
    ...everyOpenPhase,
    undo: (incident) => back(incident),
    undo_window_elapsed: (incident) => {
      const { accepted, by } = incident.stage;
      return withStage(incident, {
        phase: "merging",
        accepted,
        ...(by === undefined ? {} : { by }),
      });
    },
    main_moved: (incident, { main }) => mainMovedUnderAccept(incident, main),
    proposal_ready: (incident, event) =>
      underAccept(incident, (before) =>
        before.phase === "ready"
          ? readyProposalReady(before, event, incident.main)
          : regressedProposalReady(before, event, incident.main),
      ),
    proposal_failed: (incident, event) =>
      underAccept(incident, (before) =>
        before.phase === "ready"
          ? readyProposalFailed(before, event)
          : regressedProposalFailed(before, event),
      ),
  },
  merging: {
    ...everyOpenPhase,
    merged,
    merge_failed: (incident, { reason }) => back(incident, reason),
    main_moved: (incident, { main }) => mainMovedUnderAccept(incident, main),
    proposal_ready: (incident, event) =>
      underAccept(incident, (before) =>
        before.phase === "ready"
          ? readyProposalReady(before, event, incident.main)
          : regressedProposalReady(before, event, incident.main),
      ),
    proposal_failed: (incident, event) =>
      underAccept(incident, (before) =>
        before.phase === "ready"
          ? readyProposalFailed(before, event)
          : regressedProposalFailed(before, event),
      ),
  },
  watching: {
    ...everyOpenPhase,
    watch_progress: (incident, { eventsSinceMerge }) =>
      withStage(incident, { ...incident.stage, eventsSinceMerge }),
    watch_passed: (incident, { at }) =>
      withStage(incident, { phase: "resolved", merged: incident.stage.merged, resolvedAt: at }),
    errors_continued: (incident, { eventsSinceMerge }) =>
      withStage(incident, {
        phase: "regressed",
        merged: incident.stage.merged,
        rollback: { status: "preparing" },
        eventsSinceMerge,
      }),
  },
  regressed: {
    ...everyOpenPhase,
    main_moved: (incident, { main }) =>
      withStage(recordMain(incident, main), regressedMainMoved(incident.stage, main)),
    proposal_ready: (incident, event) =>
      applyStageResult(
        incident,
        regressedProposalReady(incident.stage, event, incident.main),
        event.at,
      ),
    proposal_failed: (incident, event) =>
      applyStageResult(incident, regressedProposalFailed(incident.stage, event), event.at),
    proposal_recovered: (incident, event) => {
      const stage = regressedProposalRecovered(incident.stage, event, incident.main);
      return stage && withStage(incident, stage);
    },
    accept,
    reject: (incident, { at, by }) =>
      withStage(incident, {
        phase: "escalated",
        reason: "kept_after_regression",
        escalatedAt: at,
        ...(by === undefined ? {} : { by }),
        merged: incident.stage.merged,
      }),
    watch_progress: (incident, { eventsSinceMerge }) =>
      withStage(incident, { ...incident.stage, eventsSinceMerge }),
  },
  resolved: {},
  escalated: {},
  failed: {},
};

/** A moved main makes the accepted proposal stale, so the merge must not go ahead on it. */
function mainMovedUnderAccept(
  incident: IncidentIn<"undo_window"> | IncidentIn<"merging">,
  main: MainRef,
): Incident {
  const recorded = recordMain(incident, main) as typeof incident;
  const before = recorded.stage.accepted.before;
  const moved =
    before.phase === "ready" ? readyMainMoved(before, main) : regressedMainMoved(before, main);
  const accepted = { ...recorded.stage.accepted, before: moved } as typeof recorded.stage.accepted;
  const stage = { ...recorded.stage, accepted };
  if (acceptedSlotStatus(stage) === "tested") return withStage(recorded, stage);
  return withStage(recorded, withNotice(moved, MAIN_MOVED_NOTICE));
}

function acceptedSlotStatus(stage: StageIn<"undo_window"> | StageIn<"merging">) {
  const { accepted } = stage;
  if (accepted.kind === "rollback") return accepted.before.rollback.status;
  return (accepted.kind === "fix" ? accepted.before.fix : accepted.before.revert)?.status;
}

type AnyHandler = (
  incident: Incident,
  event: IncidentEvent,
) => Incident | null | { refused: string };

/** The one function every change to an incident goes through. Pure: time comes in on events. */
export function transition(incident: Incident, event: IncidentEvent): TransitionResult {
  const phase = incident.stage.phase;
  // TypeScript cannot correlate the phase and event unions through the index, so the lookup is widened.
  const handler = (table[phase] as Partial<Record<IncidentEventType, AnyHandler>>)[event.type];
  const next = handler ? handler(incident, event) : null;
  if (next === null) {
    return { ok: false, error: { code: "illegal_transition", phase, event: event.type } };
  }
  if ("refused" in next) {
    return {
      ok: false,
      error: { code: "not_acceptable", phase, event: "accept", reason: next.refused },
    };
  }
  return { ok: true, incident: next };
}

/** Whether `transition` takes this event type in this phase at all, whatever the payload. */
export function takes(phase: Phase, type: IncidentEventType): boolean {
  return (table[phase] as Partial<Record<IncidentEventType, unknown>>)[type] !== undefined;
}
