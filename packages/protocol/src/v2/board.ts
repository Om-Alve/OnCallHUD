import type { TweakSource } from "../incident";
import { acceptable } from "./accept";
import {
  type Incident,
  isOpen,
  type ProposalKind,
  type ReadyStage,
  type RegressedStage,
  type Slot,
  type Stage,
} from "./incident";
import type { IncidentEvent } from "./transition";

/** At most this many agents diagnose at once unless the server is configured otherwise. */
export const DEFAULT_MAX_AGENTS = 2;
/** How long the server watches the error rate after a merge before it resolves. */
export const DEFAULT_WATCH_MS = 5 * 60_000;
/** Errors in the first part of the watch are not counted: the merge is not deployed yet. */
export const DEFAULT_WATCH_GRACE_MS = 60_000;

/**
 * Where an open incident sits in the inbox, most urgent first:
 * acting: the engineer just accepted it (undo window, merging);
 * decide: something only the engineer can do (a tested proposal, a regression, a dead end);
 * waiting: proposals exist but the machine is busy with them (re-test, revision, revert);
 * diagnosing, queued: no proposal yet;
 * watching: merged, nothing to do unless errors continue.
 */
export const INBOX_TIERS = [
  "acting",
  "decide",
  "waiting",
  "diagnosing",
  "queued",
  "watching",
] as const;
export type InboxTier = (typeof INBOX_TIERS)[number];

const BUSY: ReadonlySet<Slot["status"]> = new Set(["preparing", "revising", "retesting"]);

function readyTier(incident: Incident, stage: ReadyStage): InboxTier {
  if (acceptable(incident, "fix").ok || acceptable(incident, "revert").ok) return "decide";
  const busy = [stage.fix, stage.revert].some(
    (slot) => slot !== undefined && BUSY.has(slot.status),
  );
  return busy ? "waiting" : "decide";
}

/** The tier of an open incident; null once it has closed. */
export function inboxTier(incident: Incident): InboxTier | null {
  const stage = incident.stage;
  switch (stage.phase) {
    case "queued":
    case "diagnosing":
    case "watching":
      return stage.phase;
    case "undo_window":
    case "merging":
      return "acting";
    case "regressed":
      return "decide";
    case "ready":
      return readyTier(incident, stage);
    case "resolved":
    case "escalated":
    case "failed":
      return null;
  }
}

/** Whether the incident waits on the engineer; the inbox title counts these. */
export function needsYou(incident: Incident): boolean {
  return inboxTier(incident) === "decide";
}

/** The highest errors-per-minute in the incident's series, 0 before data arrives. */
export function peakErrorRate(incident: Incident): number {
  return incident.errorRateSeries.reduce((peak, value) => Math.max(peak, value), 0);
}

function tierRank(incident: Incident): number {
  const tier = inboxTier(incident);
  return tier === null ? INBOX_TIERS.length : INBOX_TIERS.indexOf(tier);
}

/**
 * The inbox order: tier, then P1 before P2, then the higher peak error rate, then the older
 * incident, then the incident id so the order is total and never flickers.
 */
export function compareInbox(a: Incident, b: Incident): number {
  return (
    tierRank(a) - tierRank(b) ||
    (a.severity === b.severity ? 0 : a.severity === "P1" ? -1 : 1) ||
    peakErrorRate(b) - peakErrorRate(a) ||
    a.openedAt - b.openedAt ||
    (a.incidentId < b.incidentId ? -1 : a.incidentId > b.incidentId ? 1 : 0)
  );
}

/** The open incidents in inbox order. */
export function inbox(incidents: readonly Incident[]): Incident[] {
  return incidents.filter(isOpen).sort(compareInbox);
}

/** Agents diagnosing now. Revisions are not counted: the engineer asked for them and waits. */
export function agentsRunning(incidents: readonly Incident[]): number {
  return incidents.filter((incident) => incident.stage.phase === "diagnosing").length;
}

/** The queued incidents to start now, most urgent first, without passing `maxAgents`. */
export function agentsToStart(incidents: readonly Incident[], maxAgents: number): string[] {
  const free = Math.max(0, maxAgents - agentsRunning(incidents));
  return incidents
    .filter((incident) => incident.stage.phase === "queued")
    .sort(compareInbox)
    .slice(0, free)
    .map((incident) => incident.incidentId);
}

export interface MergeOnMain {
  incidentId: string;
  repository: string;
  /** The commit main now points at. */
  mergeSha: string;
}

/** The main_moved event for every other open incident on the same repository. */
export function mainMovedEvents(
  incidents: readonly Incident[],
  merge: MergeOnMain,
): { incidentId: string; event: IncidentEvent }[] {
  return incidents
    .filter(
      (incident) =>
        isOpen(incident) &&
        incident.incidentId !== merge.incidentId &&
        incident.repository === merge.repository,
    )
    .map((incident) => ({
      incidentId: incident.incidentId,
      event: { type: "main_moved", main: { sha: merge.mergeSha, mergedBy: merge.incidentId } },
    }));
}

/** Work the server must have running for an incident in its current state. */
export type Work =
  | { kind: "diagnose" }
  | { kind: "revise"; instruction: string; via?: TweakSource }
  /** git revert of `revertOf` on a branch from main, the full suite, push, Draft PR. */
  | { kind: "prepare"; proposal: "revert" | "rollback"; revertOf: string }
  /** Bring the proposal's branch up to main, run the full suite, push. */
  | { kind: "retest"; proposal: ProposalKind }
  | { kind: "undo_timer"; deadline: number }
  | { kind: "merge"; proposal: ProposalKind }
  | { kind: "watch"; until: number };

function readyWork(stage: ReadyStage): Work[] {
  const work: Work[] = [];
  const { fix, revert } = stage;
  if (fix?.status === "revising") {
    work.push({
      kind: "revise",
      instruction: fix.instruction,
      ...(fix.via === undefined ? {} : { via: fix.via }),
    });
  }
  if (fix?.status === "retesting") work.push({ kind: "retest", proposal: "fix" });
  if (revert?.status === "preparing") {
    work.push({ kind: "prepare", proposal: "revert", revertOf: revert.commit.sha });
  }
  if (revert?.status === "retesting") work.push({ kind: "retest", proposal: "revert" });
  return work;
}

function regressedWork(stage: RegressedStage): Work[] {
  const { rollback, merged } = stage;
  if (rollback.status === "preparing") {
    return [{ kind: "prepare", proposal: "rollback", revertOf: merged.mergeSha }];
  }
  if (rollback.status === "retesting") return [{ kind: "retest", proposal: "rollback" }];
  return [];
}

function stageWork(stage: Stage): Work[] {
  switch (stage.phase) {
    case "diagnosing":
      return [{ kind: "diagnose" }];
    case "ready":
      return readyWork(stage);
    case "regressed":
      return regressedWork(stage);
    case "undo_window":
      return [
        { kind: "undo_timer", deadline: stage.undoDeadline },
        ...stageWork(stage.accepted.before),
      ];
    case "merging":
      return [
        { kind: "merge", proposal: stage.accepted.kind },
        ...stageWork(stage.accepted.before),
      ];
    case "watching":
      return [{ kind: "watch", until: stage.watchUntil }];
    case "queued":
    case "resolved":
    case "escalated":
    case "failed":
      return [];
  }
}

/**
 * What must be running for this incident. The server compares it before and after every
 * transition, starts what appeared and cancels what went away, and at boot starts all of it.
 * Queued incidents start through agentsToStart, not here.
 */
export function pendingWork(incident: Incident): Work[] {
  return stageWork(incident.stage);
}

/** A stable identity for a piece of work, for that comparison. */
export function workKey(work: Work): string {
  switch (work.kind) {
    case "diagnose":
      return "diagnose";
    case "revise":
      return `revise:${work.instruction}`;
    case "prepare":
      return `prepare:${work.proposal}:${work.revertOf}`;
    case "retest":
      return `retest:${work.proposal}`;
    case "undo_timer":
      return `undo_timer:${work.deadline}`;
    case "merge":
      return `merge:${work.proposal}`;
    case "watch":
      return `watch:${work.until}`;
  }
}

export const RESTART_NOTICES = {
  revisionLost: "Server restarted · revision lost · speak it again",
  acceptLost: "Server restarted before the merge · accept again",
} as const;

function restoreReady(stage: ReadyStage): ReadyStage {
  const fix = stage.fix;
  if (fix?.status !== "revising") return stage;
  return {
    ...stage,
    fix: { status: "tested", proposal: fix.proposal },
    notice: RESTART_NOTICES.revisionLost,
  };
}

/**
 * An incident as loaded from disk after a restart, before any work resumes. An agent run does
 * not survive a restart: a diagnosis queues again and a revision is dropped with a notice. The
 * undo window's timer is gone and the engineer may have looked away, so it reopens the stage
 * before the accept rather than merging. A merge may or may not have happened, so it stays
 * merging and the server asks GitHub before it merges again. Mechanical work (revert, rollback,
 * re-test) and the watch restart from what is stored.
 */
export function restoreAfterRestart(incident: Incident): Incident {
  const stage = incident.stage;
  switch (stage.phase) {
    case "diagnosing":
      return { ...incident, stage: { phase: "queued", queuedAt: incident.openedAt } };
    case "ready":
      return { ...incident, stage: restoreReady(stage) };
    case "undo_window": {
      const before = stage.accepted.before;
      const base = before.phase === "ready" ? restoreReady(before) : before;
      return { ...incident, stage: { ...base, notice: RESTART_NOTICES.acceptLost } };
    }
    default:
      return incident;
  }
}
