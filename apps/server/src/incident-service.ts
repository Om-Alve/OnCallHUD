import {
  type AlertFacts,
  acceptedProposal,
  agentsRunning,
  agentsToStart,
  alertsToKeep,
  type BoardMessage,
  type BranchRecord,
  CLOSED_ISSUES_LIMIT,
  type ClientMessage,
  type ClosedStage,
  commandEvent,
  groupKey,
  type Incident,
  type IncidentCommand,
  type IncidentEvent,
  type IncidentIn,
  type Issue,
  inbox,
  isOpen,
  type MergedChange,
  mainMovedEvents,
  type OwedEffect,
  type Proposal,
  type ProposalKind,
  type PullRequest,
  pendingWork,
  type RecentIncident,
  restoreAfterRestart,
  type Slot,
  type Stage,
  severityOf,
  type TransitionResult,
  transition,
  type Work,
  workKey,
} from "@oncall-hud/protocol";
import {
  awaitingMergeText,
  closedNote,
  escalatedText,
  failedText,
  type Handles,
  leftoverNote,
  mergeNote,
  type PhonePage,
  readyText,
  regressedText,
  rejectionNote,
  resolvedText,
  restartedText,
  resumedText,
  triageText,
  tweakedText,
  unchosenNote,
  watchingText,
} from "./chat-text";
import {
  HeadMovedError,
  type NeedsHumanReason,
  type Ports,
  RECOVERED_NOTICE,
  type SourceControl,
} from "./ports";
import { NOT_ACTIVE, refusal } from "./refusals";
import type { Repositories } from "./repositories";
import type { StateStore } from "./state";
import type { Diagnosed, WorkContext } from "./workshop";

export type VoiceTweak = Extract<ClientMessage, { type: "VOICE_TWEAK" }>;
export type Refusal = { ok: false; code: string; message: string; incidentId: string };
export type CommandResult = { ok: true } | Refusal;
/** The words of a spoken tweak, for the wearer to confirm. */
export type Heard = { ok: true; transcript: string } | Refusal;
/** What an alert did: opened an incident, counted again on one, or joined one by its group. */
export type IntakeResult = { incidentId: string; outcome: "opened" | "seen" | "joined" };
export type Logger = (message: string, error?: unknown) => void;

export interface IncidentServiceOptions {
  ports: Ports;
  services: string[];
  handles: Handles;
  /** The repositories the fixes go to, by the service an incident is on. */
  repositories: Repositories;
  maxAgents: number;
  watch: { ms: number; graceMs: number };
  now: () => number;
  /** Holds the open incidents and the next incident number across restarts. */
  state: StateStore;
  setTimer: (fn: () => void, ms: number) => () => void;
  log: Logger;
  /**
   * The phone page for an incident, when the server knows the address a phone reaches it at. The
   * messages that ask for a decision then link to it, and say so when no paired device is
   * connected.
   */
  phonePage?: (incidentId: string) => PhonePage;
}

interface Entry {
  incident: Incident;
  // One thread reference per chat channel, undefined where the first post failed.
  threads: Promise<(string | undefined)[]>;
  /** The threads once the first post answered, which the state file keeps. */
  threadRefs?: (string | undefined)[];
  readyPinged: boolean;
  /** The agent's cause, kept for the closing messages; the stage drops it after the accept. */
  rootCause?: string;
  /** What the count of errors since the merge is made of; see eventsSinceMerge. */
  sinceMerge?: { sentry: number; alertedAt: Set<number> };
  /** Running work by workKey, each with its cancel. */
  work: Map<string, () => void>;
  cancelSeries?: () => void;
  /** Settles once the runbook search at intake has annotated the incident or given up. */
  runbookSearched: Promise<void>;
}

const NOT_UNDERSTOOD = "Didn't catch that. Hold and speak again.";
const RECENT_LIMIT = 10;
const OWED_LABEL: Record<OwedEffect["kind"], string> = {
  chat: "Chat post",
  post_mortem: "Post-mortem",
  needs_human: "Marking needs-human",
};
/**
 * A close on GitHub or an owed effect that failed is tried again after this long, then after twice
 * as long each time up to RETRY_MAX_MS, while the server runs; the next start tries it too.
 */
export const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 300_000;
// Sentry ingests with a delay, so the newest minute fills in after the alert arrives.
const SERIES_REFRESH_MS = 20_000;
/** How often an accepted PR that a person merges on GitHub (ACCEPT_MODE=ready) is checked. */
export const MERGE_POLL_MS = 10_000;
/** How often the watch after a merge asks for the incident's events. */
const WATCH_POLL_MS = 5_000;

/** A transcript worth sending to the agent: at least two words once punctuation is gone. */
function isInstruction(transcript: string): boolean {
  const words = transcript
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return words.length >= 2;
}

function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n")[0]?.trim() || "unknown error";
}

function issueFrom(alert: AlertFacts, now: number): Issue {
  const seenAt = alert.firstSeenAt ?? now;
  return {
    issueId: alert.issueId,
    title: alert.title,
    culprit: alert.culprit,
    url: alert.issueUrl,
    level: alert.level,
    events: 1,
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
  };
}

/** The stage the engineer last decided on: itself, or the one under an accept. */
function decisionStage(stage: Stage): Stage {
  return stage.phase === "undo_window" || stage.phase === "merging" ? stage.accepted.before : stage;
}

/** The proposal in a slot, wherever the slot sits (the stage, or the one under an accept). */
function slotProposal(incident: Incident, kind: ProposalKind): Proposal | undefined {
  const stage = decisionStage(incident.stage);
  let slot: Slot | undefined;
  if (stage.phase === "ready" && kind !== "rollback") slot = stage[kind];
  else if (stage.phase === "regressed" && kind === "rollback") slot = stage.rollback;
  return slot && "proposal" in slot ? slot.proposal : undefined;
}

/**
 * The incident as the workshop needs it: with the stage the engineer decided on, so work that
 * goes on under an undo window or a merge sees the ready or regressed stage it belongs to.
 */
function forWork(incident: Incident): Incident {
  return { ...incident, stage: decisionStage(incident.stage) };
}

type Held = { kind: ProposalKind; proposal: Proposal };
type JobContext = WorkContext & { current: () => boolean };

/** Every proposal a stage holds, with its kind: on offer, accepted or merged. */
function heldProposals(stage: Stage): Held[] {
  const slotted = (kind: ProposalKind, slot: Slot | undefined): Held[] =>
    slot && "proposal" in slot && slot.proposal ? [{ kind, proposal: slot.proposal }] : [];
  const merged = (change: MergedChange | undefined): Held[] =>
    change ? [{ kind: change.kind, proposal: change.proposal }] : [];
  switch (stage.phase) {
    case "ready":
      return [...slotted("fix", stage.fix), ...slotted("revert", stage.revert)];
    case "regressed":
      return [...merged(stage.merged), ...slotted("rollback", stage.rollback)];
    case "undo_window":
    case "merging":
      return heldProposals(stage.accepted.before);
    case "watching":
    case "resolved":
      return merged(stage.merged);
    case "escalated":
      return [...merged(stage.merged), ...merged(stage.rollback)];
    default:
      return [];
  }
}

/** A recorded branch with its repository, which an older state file leaves out. */
type KnownBranch = BranchRecord & { repository: string };
type BranchTarget = Omit<KnownBranch, "incidentId" | "proposal">;

const isBranch = (incidentId: string, branch: string) => (record: BranchRecord) =>
  record.incidentId === incidentId && record.branch === branch;

const branchOf =
  (repository: string) =>
  ({ kind, proposal }: Held): BranchTarget => ({
    repository,
    kind,
    branch: proposal.pullRequest.branch,
    headSha: proposal.pullRequest.headSha,
  });

/**
 * The board: every open incident, the work each one needs running, and the one-shot effects of
 * entering a phase. Every change goes through `transition`; after each, the work `pendingWork`
 * lists is started or cancelled, queued incidents start under the agent limit, the state file
 * is written and every client gets the new BOARD.
 */
export class IncidentService {
  private readonly open = new Map<string, Entry>();
  private readonly alerts = new Map<string, AlertFacts>();
  /** The closed incident each issue last belonged to, for previousIncidentId; oldest first. */
  private readonly closedIssues = new Map<string, string>();
  /** Every branch the workshop pushed, recorded before the push, until it is deleted. */
  private branches: KnownBranch[];
  /** What closing incidents still owes: chat messages, post-mortems, needs-human marks. */
  private owed: OwedEffect[];
  private readonly subscribers = new Set<(message: BoardMessage) => void>();
  /** The cancels of the retries waiting to run. */
  private readonly retries = new Set<() => void>();
  /** Per repository: merges, and reads of main that may move incidents, run one at a time. */
  private readonly mainLocks = new Map<string, Promise<void>>();
  private recent: RecentIncident[];
  private nextNumber: number;
  /** Main of each repository as the server last read it or merged it. */
  private readonly mains = new Map<string, string>();
  private depth = 0;
  private stopped = false;

  constructor(private readonly options: IncidentServiceOptions) {
    const state = options.state.load();
    this.nextNumber = state.nextIncidentNumber;
    this.recent = state.recent;
    this.owed = state.owed;
    for (const closed of [...state.closedIssues].reverse()) {
      this.closedIssues.set(closed.issueId, closed.incidentId);
    }
    for (const alert of state.alerts) this.alerts.set(alert.issueId, alert);
    const notes = new Map(state.notes.map((note) => [note.incidentId, note]));
    for (const incident of state.incidents) {
      const note = notes.get(incident.incidentId);
      const threadRefs = note?.threads?.map((ref) => ref ?? undefined);
      // A file from before notes were kept has the cause only while the stage still carries it.
      const decided = decisionStage(incident.stage);
      const rootCause =
        note?.rootCause ?? (decided.phase === "ready" ? decided.rootCause : undefined);
      this.open.set(incident.incidentId, {
        incident,
        threads: Promise.resolve(threadRefs ?? []),
        ...(threadRefs ? { threadRefs } : {}),
        readyPinged: !["queued", "diagnosing"].includes(incident.stage.phase),
        ...(rootCause === undefined ? {} : { rootCause }),
        work: new Map(),
        runbookSearched: Promise.resolve(),
      });
    }
    this.branches = state.branches.map((record) => ({
      ...record,
      repository:
        record.repository ??
        this.open.get(record.incidentId)?.incident.repository ??
        options.repositories.all[0],
    }));
  }

  private sourceControl(incident: Pick<Incident, "repository">): SourceControl {
    return this.options.ports.sourceControlOf(incident.repository);
  }

  /**
   * Resumes the stored incidents: a push whose result was lost is taken up, each
   * incident is restored, what earlier attempts left on GitHub is closed, main is read and a push
   * made while the server was down is dispatched, then their work restarts and queued ones start.
   */
  async start(): Promise<void> {
    const recovered = new Map<string, IncidentEvent[]>();
    for (const entry of this.open.values()) {
      recovered.set(entry.incident.incidentId, await this.pushesNotTakenUp(entry));
    }
    for (const entry of this.open.values()) {
      const id = entry.incident.incidentId;
      entry.incident = this.restore(entry.incident, recovered.get(id) ?? []);
      if (entry.threadRefs?.some((ref) => ref !== undefined)) {
        this.postToChat(entry, resumedText(entry.incident));
      } else {
        entry.threads = this.postFirst(entry, restartedText(entry.incident));
      }
      this.refreshSeries(entry);
      this.options.log(`restored ${id} (${entry.incident.stage.phase})`);
    }
    for (const effect of this.owed) void this.settle(effect);
    await this.discardLeftovers();
    const landed = await this.mergedWhileDown();
    const heads = await Promise.all(
      this.options.repositories.all.map(async (repository) => ({
        repository,
        head: await this.readMain(repository),
      })),
    );
    this.batch(() => {
      for (const [entry, mergeSha] of landed) this.landed(entry, mergeSha);
      for (const { repository, head } of heads) {
        if (head !== undefined) this.mainMoved(repository, head);
      }
      for (const entry of this.open.values()) this.reconcile(entry);
      this.startAgents();
    });
    // A search the server did not outlive left no runbook. A diagnosis just started waits for it.
    for (const entry of this.open.values()) {
      const alert = this.primaryAlert(entry.incident);
      if (alert && !entry.incident.runbook) {
        entry.runbookSearched = this.searchRunbook(entry.incident.incidentId, alert);
      }
    }
  }

  /**
   * The stored incident as it resumes: the pushes found are applied to the stage it was stored
   * in where that stage takes them, otherwise to the stage restoreAfterRestart gives it.
   */
  private restore(stored: Incident, found: IncidentEvent[]): Incident {
    let incident = stored;
    const later: IncidentEvent[] = [];
    for (const event of found) {
      const result = transition(incident, event);
      if (result.ok) incident = result.incident;
      else later.push(event);
    }
    incident = restoreAfterRestart(incident);
    for (const event of later) {
      const result = transition(incident, event);
      if (result.ok) incident = result.incident;
      else this.options.log(`${incident.incidentId} could not take up a recovered push`);
    }
    return incident;
  }

  /** For each proposal: the tested push on its PR the stored incident does not know of. */
  private async pushesNotTakenUp(entry: Entry): Promise<IncidentEvent[]> {
    const found: IncidentEvent[] = [];
    for (const kind of ["fix", "revert", "rollback"] as const) {
      const proposal = slotProposal(entry.incident, kind);
      if (!proposal) continue;
      const event = await this.recordedPush(entry.incident, kind, proposal);
      if (event) found.push(event);
    }
    return found;
  }

  /**
   * proposal_recovered when the PR's head is not the proposal's but is a commit the workshop
   * recorded as tested before pushing it to that PR. A head nobody recorded is someone else's
   * push, which is never taken up: accepting the proposal is then refused at the merge.
   */
  private async recordedPush(
    incident: Incident,
    kind: ProposalKind,
    proposal: Proposal,
    options: { head?: string; notice?: string } = {},
  ): Promise<IncidentEvent | undefined> {
    const { incidentId } = incident;
    const pr = proposal.pullRequest;
    const record = this.branches.find(
      (known) =>
        known.incidentId === incidentId &&
        known.kind === kind &&
        known.branch === pr.branch &&
        known.headSha !== pr.headSha &&
        known.proposal?.pullRequest.number === pr.number,
    );
    if (!record?.proposal) return undefined;
    let head = options.head;
    if (head === undefined) {
      try {
        const answer = await this.sourceControl(incident).pullRequestHead(pr);
        if (!answer.open) return undefined;
        head = answer.headSha;
      } catch (error) {
        this.options.log(`Reading PR #${pr.number} failed for ${incidentId}`, error);
        return undefined;
      }
    }
    if (head !== record.headSha) {
      if (head !== pr.headSha) {
        this.options.log(
          `PR #${pr.number} of ${incidentId} is at ${head.slice(0, 7)}, which the server did not push`,
        );
      }
      return undefined;
    }
    this.options.log(
      `PR #${pr.number} of ${incidentId} holds ${head.slice(0, 7)}, which the server tested and pushed; taking it up`,
    );
    return {
      type: "proposal_recovered",
      proposal: kind,
      value: record.proposal,
      ...(options.notice === undefined ? {} : { notice: options.notice }),
    };
  }

  /**
   * Closes and deletes what no open incident holds: the PR and branch of an attempt that was cut
   * off before its result was saved, and those of incidents that closed before GitHub had closed
   * them. The work that follows then makes the only PR for its slot.
   */
  private async discardLeftovers(): Promise<void> {
    const held = new Set(
      [...this.open.values()].flatMap(({ incident }) =>
        heldProposals(incident.stage).map(
          ({ proposal }) => `${incident.incidentId} ${proposal.pullRequest.branch}`,
        ),
      ),
    );
    const leftovers = new Map<string, BranchTarget[]>();
    for (const { incidentId, proposal: _proposal, ...target } of this.branches) {
      if (held.has(`${incidentId} ${target.branch}`)) continue;
      leftovers.set(incidentId, [...(leftovers.get(incidentId) ?? []), target]);
    }
    await Promise.all(
      [...leftovers].map(([incidentId, targets]) =>
        this.discard(
          incidentId,
          targets,
          this.open.has(incidentId) ? leftoverNote(incidentId) : closedNote(incidentId),
        ),
      ),
    );
  }

  /**
   * Merges GitHub completed before the server stopped. They are dispatched before main is
   * compared, or the incident's own merge would look like a push and send it back to re-test.
   */
  private async mergedWhileDown(): Promise<[Entry, string][]> {
    const landed: [Entry, string][] = [];
    for (const entry of this.open.values()) {
      const stage = entry.incident.stage;
      if (stage.phase !== "merging") continue;
      try {
        const mergeSha = await this.sourceControl(entry.incident).mergedSha(
          acceptedProposal(stage).pullRequest,
        );
        if (mergeSha !== undefined) landed.push([entry, mergeSha]);
      } catch (error) {
        this.options.log(`Asking whether ${entry.incident.incidentId} merged failed`, error);
      }
    }
    return landed;
  }

  /** Cancels every timer and running job; nothing is dispatched or written afterwards. */
  stop(): void {
    this.stopped = true;
    for (const cancel of this.retries) cancel();
    this.retries.clear();
    for (const entry of this.open.values()) {
      for (const cancel of entry.work.values()) cancel();
      entry.work.clear();
      entry.cancelSeries?.();
    }
  }

  board(): BoardMessage {
    const incidents = [...this.open.values()].map((entry) => entry.incident);
    return {
      type: "BOARD",
      serverTime: this.options.now(),
      services: this.options.services,
      agents: { running: agentsRunning(incidents), max: this.options.maxAgents },
      // The runbook is the agent's reference, and the lens does not show it.
      incidents: inbox(incidents).map(({ runbook: _runbook, ...onLens }) => onLens),
      recent: this.recent,
    };
  }

  subscribe(listener: (message: BoardMessage) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  // --- Alert intake (6.1) ----------------------------------------------------------------

  receiveAlert(alert: AlertFacts): IntakeResult {
    const now = this.options.now();
    const seenAt = alert.firstSeenAt ?? now;
    const entries = [...this.open.values()];
    const owner = entries.find((entry) =>
      entry.incident.issues.some((issue) => issue.issueId === alert.issueId),
    );
    if (owner) {
      const issue = owner.incident.issues.find((known) => known.issueId === alert.issueId);
      const id = owner.incident.incidentId;
      this.batch(() => {
        this.dispatch(id, {
          type: "issue_seen",
          issueId: alert.issueId,
          events: (issue?.events ?? 0) + 1,
          lastSeenAt: seenAt,
        });
        this.errorsAfterMerge(id, seenAt, now);
      });
      return { incidentId: id, outcome: "seen" };
    }
    const key = groupKey(alert);
    const group = entries.find((entry) => entry.incident.groupKey === key);
    if (group) {
      const id = group.incident.incidentId;
      this.alerts.set(alert.issueId, alert);
      this.batch(() => {
        this.dispatch(id, { type: "issue_joined", issue: issueFrom(alert, now) });
        this.errorsAfterMerge(id, seenAt, now);
      });
      return { incidentId: id, outcome: "joined" };
    }
    return { incidentId: this.openIncident(alert, key, now), outcome: "opened" };
  }

  /**
   * An alert's event for an incident that merged: it counts once the grace period is over, by
   * the time the event happened, so a late webhook for an event before the merge never does.
   */
  private errorsAfterMerge(incidentId: string, eventAt: number, now: number): void {
    const entry = this.open.get(incidentId);
    const stage = entry?.incident.stage;
    if (!entry || (stage?.phase !== "watching" && stage?.phase !== "regressed")) return;
    if (eventAt < stage.merged.mergedAt) return;
    entry.sinceMerge ??= { sentry: stage.eventsSinceMerge, alertedAt: new Set() };
    entry.sinceMerge.alertedAt.add(eventAt);
    const eventsSinceMerge = this.eventsSinceMerge(entry);
    if (
      stage.phase === "watching" &&
      eventAt >= stage.merged.mergedAt + this.options.watch.graceMs
    ) {
      this.dispatch(incidentId, { type: "errors_continued", at: now, eventsSinceMerge });
    } else if (eventsSinceMerge !== stage.eventsSinceMerge) {
      this.dispatch(incidentId, { type: "watch_progress", eventsSinceMerge });
    }
  }

  /**
   * The errors since the merge the lens shows: Sentry's count, the one the watch decides on. An
   * alert's event is in that count once Sentry has ingested it, so alerts are never added to it;
   * until then the events alerts reported (one per event time, as the poller and the webhook
   * report the same event) stand in for it.
   */
  private eventsSinceMerge(entry: Entry): number {
    const counts = entry.sinceMerge;
    return counts ? Math.max(counts.sentry, counts.alertedAt.size) : 0;
  }

  private openIncident(alert: AlertFacts, key: string, now: number): string {
    const incidentId = `INC-${this.nextNumber}`;
    this.nextNumber += 1;
    const previous = this.closedIssues.get(alert.issueId);
    const repository = this.options.repositories.of(alert.service);
    const main = this.mains.get(repository);
    const incident: Incident = {
      incidentId,
      service: alert.service,
      severity: severityOf(alert.level),
      repository,
      groupKey: key,
      issues: [issueFrom(alert, now)],
      errorRateSeries: [],
      openedAt: now,
      ...(main === undefined ? {} : { main: { sha: main } }),
      ...(previous === undefined ? {} : { previousIncidentId: previous }),
      stage: { phase: "queued", queuedAt: now },
    };
    this.alerts.set(alert.issueId, alert);
    const entry: Entry = {
      incident,
      threads: Promise.resolve([]),
      readyPinged: false,
      work: new Map(),
      runbookSearched: Promise.resolve(),
    };
    this.open.set(incidentId, entry);
    this.batch(() => {
      this.startAgents();
      this.opened(entry, alert);
    });
    return incidentId;
  }

  /** The effects of entering queued: triage post, incident log row, runbook, error series. */
  private opened(entry: Entry, alert: AlertFacts): void {
    const { incident } = entry;
    const id = incident.incidentId;
    const waiting = incident.stage.phase === "queued";
    entry.threads = this.postFirst(entry, triageText(incident, alert, waiting));
    this.options.ports.incidentLog.createIncident(incident).then(
      ({ pageId }) => this.dispatchLater(id, { type: "annotated", notionIncidentPageId: pageId }),
      (error) => this.options.log(`Incident log row failed for ${id}`, error),
    );
    entry.runbookSearched = this.searchRunbook(id, alert);
    this.refreshSeries(entry);
  }

  private primaryAlert(incident: Incident): AlertFacts | undefined {
    return this.alerts.get(incident.issues[0]?.issueId ?? "");
  }

  private searchRunbook(id: string, alert: AlertFacts): Promise<void> {
    return this.options.ports.runbooks.search(`${alert.title} ${alert.culprit}`.trim()).then(
      ([match]) => {
        if (!match || this.open.get(id)?.incident.runbook) return;
        this.dispatchLater(id, {
          type: "annotated",
          runbook: match,
        });
      },
      (error) => this.options.log(`Runbook search failed for ${id}`, error),
    );
  }

  // --- Commands --------------------------------------------------------------------------

  command(command: IncidentCommand): CommandResult {
    if (!this.open.has(command.incidentId)) return this.refused(command);
    const result = this.batch(() =>
      this.dispatch(command.incidentId, commandEvent(command, this.options.now())),
    );
    if (result.ok) return { ok: true };
    if (result.error.code !== "not_acceptable") return this.refused(command);
    const { reason } = result.error;
    return { ok: false, code: "not_acceptable", message: reason, incidentId: command.incidentId };
  }

  /** A failed dispatch leaves the incident as it was, so the refusal reads its current stage. */
  private refused(command: IncidentCommand | VoiceTweak): Refusal {
    const { incidentId } = command;
    const entry = this.open.get(incidentId);
    return entry
      ? {
          ok: false,
          code: "illegal_command",
          message: refusal(command, entry.incident),
          incidentId,
        }
      : { ok: false, code: "unknown_incident", message: NOT_ACTIVE, incidentId };
  }

  /**
   * Transcribes a spoken tweak. It revises nothing: the wearer confirms the words with a
   * TWEAK_TEXT. A fix that cannot be revised, before or after the transcription, is refused here,
   * so the wearer is not asked to confirm words that could not be sent.
   */
  async voiceTweak(command: VoiceTweak): Promise<Heard> {
    const incidentId = command.incidentId;
    if (!this.revisable(incidentId)) return this.refused(command);
    const pcm = Buffer.from(command.pcmBase64, "base64");
    let transcript: string;
    try {
      transcript = (
        await this.options.ports.transcriber.transcribe(pcm, command.sampleRate)
      ).trim();
    } catch (error) {
      this.options.log(`Transcription failed for ${incidentId}`, error);
      return { ok: false, code: "not_understood", message: NOT_UNDERSTOOD, incidentId };
    }
    if (!isInstruction(transcript)) {
      this.options.log(`Voice tweak for ${incidentId} heard ${JSON.stringify(transcript)}`);
      return { ok: false, code: "not_understood", message: NOT_UNDERSTOOD, incidentId };
    }
    if (!this.revisable(incidentId)) return this.refused(command);
    return { ok: true, transcript };
  }

  private revisable(incidentId: string): boolean {
    const stage = this.open.get(incidentId)?.incident.stage;
    return (
      stage?.phase === "ready" && (stage.fix?.status === "tested" || stage.fix?.status === "failed")
    );
  }

  // --- Dispatch --------------------------------------------------------------------------

  /** Runs `change`; the state file and the BOARD go out once, when the outermost change ends. */
  private batch<T>(change: () => T): T {
    this.depth += 1;
    try {
      return change();
    } finally {
      this.depth -= 1;
      if (this.depth === 0 && !this.stopped) {
        this.persist();
        this.broadcast();
      }
    }
  }

  /** For results that arrive later, from a promise or a timer. */
  private dispatchLater(incidentId: string, event: IncidentEvent): TransitionResult | undefined {
    if (this.stopped) return undefined;
    return this.batch(() => this.dispatch(incidentId, event));
  }

  private dispatch(incidentId: string, event: IncidentEvent): TransitionResult {
    const entry = this.open.get(incidentId);
    if (!entry) {
      return {
        ok: false,
        error: { code: "illegal_transition", phase: "resolved", event: event.type },
      };
    }
    const before = entry.incident;
    const result = transition(before, event);
    if (!result.ok) return result;
    entry.incident = result.incident;
    if (isOpen(result.incident)) this.reconcile(entry);
    else this.close(entry, before);
    if (before.stage.phase !== result.incident.stage.phase) this.enter(entry, before);
    this.startAgents();
    return result;
  }

  private startAgents(): void {
    const incidents = [...this.open.values()].map((entry) => entry.incident);
    for (const incidentId of agentsToStart(incidents, this.options.maxAgents)) {
      this.dispatch(incidentId, { type: "agent_started", at: this.options.now() });
    }
  }

  /** Main of `repository` moved to `sha`: each of its open incidents that does not know hears of it. */
  private mainMoved(repository: string, sha: string): void {
    this.mains.set(repository, sha);
    for (const entry of [...this.open.values()]) {
      if (entry.incident.repository !== repository) continue;
      if (entry.incident.main?.sha === sha) continue;
      this.dispatch(entry.incident.incidentId, { type: "main_moved", main: { sha } });
    }
  }

  private async readMain(repository: string): Promise<string | undefined> {
    try {
      return await this.options.ports.sourceControlOf(repository).mainHead();
    } catch (error) {
      this.options.log(`Reading main of ${repository} failed`, error);
      return undefined;
    }
  }

  /**
   * Runs `body` after everything already queued on this repository's main, so a merge in flight
   * is never sent back to ready by a main read meanwhile.
   */
  private withMain(repository: string, body: () => Promise<void>): Promise<void> {
    const turn = (this.mainLocks.get(repository) ?? Promise.resolve()).then(body);
    this.mainLocks.set(
      repository,
      turn.catch(() => {}),
    );
    return turn;
  }

  /**
   * Before a tested proposal lands: if it was tested on a main the server has not heard of, main
   * is read again, so the proposal is compared with the main as it is, not as it was.
   */
  private catchUpMain(repository: string, testedOn: string): Promise<void> {
    if (testedOn === this.mains.get(repository)) return Promise.resolve();
    return this.withMain(repository, async () => {
      const head = await this.readMain(repository);
      if (head !== undefined && head !== this.mains.get(repository) && !this.stopped) {
        this.batch(() => this.mainMoved(repository, head));
      }
    });
  }

  // --- Work (4.3) ------------------------------------------------------------------------

  /** Starts the work pendingWork lists and is not running; cancels what is running and not listed. */
  private reconcile(entry: Entry): void {
    if (this.stopped) return;
    const wanted = new Map(pendingWork(entry.incident).map((work) => [workKey(work), work]));
    for (const [key, cancel] of [...entry.work]) {
      if (!wanted.has(key)) {
        entry.work.delete(key);
        cancel();
      }
    }
    for (const [key, work] of wanted) {
      if (!entry.work.has(key)) entry.work.set(key, this.run(entry, key, work));
    }
  }

  private run(entry: Entry, key: string, work: Work): () => void {
    switch (work.kind) {
      case "diagnose":
        return this.job(entry, key, { kind: "fix" }, (context) =>
          this.diagnose(entry, key, context),
        );
      case "revise":
        return this.job(
          entry,
          key,
          {
            kind: "fix",
            // What proposal_ready would make of the revision: the tweak joins the applied ones.
            finalize: (revised) => ({
              ...revised,
              appliedTweaks: [
                ...(slotProposal(entry.incident, "fix")?.appliedTweaks ?? []),
                {
                  instruction: work.instruction,
                  ...(work.via === undefined ? {} : { via: work.via }),
                  appliedAt: this.options.now(),
                },
              ],
            }),
          },
          (context) =>
            this.mechanical(
              entry,
              key,
              "fix",
              context.current,
              () =>
                this.options.ports.workshop.revise(
                  { incident: forWork(entry.incident), instruction: work.instruction },
                  context,
                ),
              (result, proposal) => {
                if (result.ok) {
                  this.postToChat(
                    entry,
                    tweakedText(work.instruction, proposal, this.options.handles, work.via),
                  );
                } else {
                  this.options.log(
                    `The revision of ${entry.incident.incidentId} arrived when the fix could not take it`,
                  );
                }
              },
            ),
        );
      case "prepare":
        return this.job(entry, key, { kind: work.proposal }, (context) =>
          this.mechanical(entry, key, work.proposal, context.current, () =>
            this.options.ports.workshop.prepare(
              {
                incident: forWork(entry.incident),
                proposal: work.proposal,
                revertOf: work.revertOf,
              },
              context,
            ),
          ),
        );
      case "retest":
        return this.job(entry, key, { kind: work.proposal }, (context) =>
          this.mechanical(entry, key, work.proposal, context.current, () => {
            const proposal = slotProposal(entry.incident, work.proposal);
            if (!proposal) throw new Error(`No ${work.proposal} to re-test`);
            return this.options.ports.workshop.retest(
              { incident: forWork(entry.incident), proposal },
              context,
            );
          }),
        );
      case "undo_timer":
        return this.options.setTimer(
          () => {
            if (entry.work.get(key) === undefined) return;
            entry.work.delete(key);
            this.dispatchLater(entry.incident.incidentId, { type: "undo_window_elapsed" });
          },
          Math.max(0, work.deadline - this.options.now()),
        );
      case "merge":
        return this.merge(entry, key);
      case "watch":
        return this.watch(entry, key, work.until);
    }
  }

  /**
   * Runs one workshop call; its result counts only while this work is still the running one.
   * Its pushes are recorded as the `kind` of proposal, a push to an open PR with the proposal
   * as `finalize` makes it.
   */
  private job(
    entry: Entry,
    key: string,
    pushes: { kind: ProposalKind; finalize?: (proposal: Proposal) => Proposal },
    body: (context: JobContext) => Promise<void>,
  ): () => void {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && !this.stopped;
    const id = entry.incident.incidentId;
    const context: JobContext = {
      signal: controller.signal,
      current,
      onStep: (step) => {
        if (current() && entry.incident.stage.phase === "diagnosing") {
          this.dispatchLater(id, { type: "progress", step });
        }
      },
      beforePush: ({ branch, headSha, proposal }) => {
        if (!current() || this.open.get(id) !== entry) {
          throw new Error(`${id} no longer wants this work; nothing was pushed`);
        }
        const finalize = pushes.finalize ?? ((value: Proposal) => value);
        const record: KnownBranch = {
          incidentId: id,
          repository: entry.incident.repository,
          kind: pushes.kind,
          branch,
          headSha,
          ...(proposal === undefined ? {} : { proposal: finalize(proposal) }),
        };
        this.branches = [...this.branches.filter((known) => !isBranch(id, branch)(known)), record];
        this.persist();
      },
    };
    queueMicrotask(() => {
      if (!current()) return;
      body(context).catch((error) => this.options.log(`Work ${key} failed for ${id}`, error));
    });
    return () => controller.abort();
  }

  /** Marks the work done so the next reconcile may start it again, then dispatches its result. */
  private finish(
    entry: Entry,
    key: string,
    current: () => boolean,
    event: IncidentEvent,
  ): TransitionResult | undefined {
    if (!current()) return undefined;
    entry.work.delete(key);
    return this.dispatchLater(entry.incident.incidentId, event);
  }

  private async diagnose(entry: Entry, key: string, context: JobContext): Promise<void> {
    // The workshop shows the agent the runbook the incident carries, so the search goes first.
    await entry.runbookSearched;
    if (!context.current()) return;
    const { incident } = entry;
    const alert = this.primaryAlert(incident);
    const failed = (reason: string): IncidentEvent => ({
      type: "agent_failed",
      reason,
      at: this.options.now(),
    });
    if (!alert) {
      this.finish(entry, key, context.current, failed("The alert behind the incident was lost"));
      return;
    }
    let diagnosed: Diagnosed;
    try {
      diagnosed = await this.options.ports.workshop.diagnose(
        { incident: forWork(incident), alert },
        context,
      );
    } catch (error) {
      this.finish(entry, key, context.current, failed(oneLine(error)));
      return;
    }
    if (!context.current()) return;
    if (diagnosed.fix) await this.catchUpMain(incident.repository, diagnosed.fix.testedOn);
    entry.rootCause = diagnosed.rootCause;
    const result = this.finish(entry, key, context.current, {
      type: "diagnosed",
      rootCause: diagnosed.rootCause,
      ...(diagnosed.fix ? { fix: diagnosed.fix } : {}),
      ...(diagnosed.suspectCommit ? { suspectCommit: diagnosed.suspectCommit } : {}),
    });
    if (result && !result.ok) {
      this.dispatchLater(
        incident.incidentId,
        failed("Claude found a cause but no change to offer"),
      );
    }
  }

  /** A revision, revert, rollback or re-test: the workshop's result becomes the slot's next state. */
  private async mechanical(
    entry: Entry,
    key: string,
    kind: ProposalKind,
    current: () => boolean,
    call: () => Promise<Proposal>,
    onResult?: (result: TransitionResult, proposal: Proposal) => void,
  ): Promise<void> {
    let proposal: Proposal;
    try {
      proposal = await call();
    } catch (error) {
      this.finish(entry, key, current, {
        type: "proposal_failed",
        proposal: kind,
        reason: oneLine(error),
        at: this.options.now(),
      });
      return;
    }
    if (!current()) return;
    await this.catchUpMain(entry.incident.repository, proposal.testedOn);
    const result = this.finish(entry, key, current, {
      type: "proposal_ready",
      proposal: kind,
      value: proposal,
      at: this.options.now(),
    });
    if (!result) return;
    if (onResult) onResult(result, proposal);
    else if (!result.ok) {
      this.options.log(
        `The ${kind} of ${entry.incident.incidentId} arrived when it could not land`,
      );
    }
  }

  // --- Merging, one at a time per repository (6.6) ---------------------------------------

  private merge(entry: Entry, key: string): () => void {
    let cancelled = false;
    let cancelTimer: (() => void) | undefined;
    const id = entry.incident.incidentId;
    const repository = entry.incident.repository;
    const current = () => !cancelled && !this.stopped && entry.work.has(key);
    // ACCEPT_MODE=ready: the PR is marked ready and a person merges it on GitHub. The incident
    // stays merging until GitHub says it merged, outside the lock so other merges go on.
    const waitForGitHub = (pullRequest: PullRequest) => {
      const poll = () => {
        cancelTimer = this.options.setTimer(() => void tick(), MERGE_POLL_MS);
      };
      const tick = async () => {
        if (!current()) return;
        let mergeSha: string | undefined;
        let open = true;
        try {
          const sourceControl = this.sourceControl(entry.incident);
          mergeSha = await sourceControl.mergedSha(pullRequest);
          if (mergeSha === undefined)
            open = (await sourceControl.pullRequestHead(pullRequest)).open;
        } catch (error) {
          this.options.log(`Asking whether ${id} merged failed`, error);
        }
        if (!current()) return;
        if (mergeSha !== undefined) {
          const sha = mergeSha;
          await this.withMain(repository, async () => {
            if (!current()) return;
            entry.work.delete(key);
            this.batch(() => this.landed(entry, sha));
          });
        } else if (!open) {
          this.finish(entry, key, current, {
            type: "merge_failed",
            reason: `PR #${pullRequest.number} was closed on GitHub without a merge`,
          });
        } else {
          poll();
        }
      };
      poll();
    };
    this.withMain(repository, async () => {
      if (!current()) return;
      const waiting = await this.mergeNow(entry, key, current);
      if (waiting) waitForGitHub(waiting);
    }).catch((error) => this.options.log(`Merging ${id} failed`, error));
    return () => {
      cancelled = true;
      cancelTimer?.();
    };
  }

  /** Merges the accepted proposal; returns its PR when it was only marked ready for review. */
  private async mergeNow(
    entry: Entry,
    key: string,
    current: () => boolean,
  ): Promise<PullRequest | undefined> {
    const stage = entry.incident.stage;
    if (stage.phase !== "merging") return;
    const id = entry.incident.incidentId;
    const proposal = acceptedProposal(stage);
    const pullRequest = proposal.pullRequest;
    let mergeSha: string | undefined;
    try {
      const sourceControl = this.sourceControl(entry.incident);
      // After a restart the merge may already have happened before the crash.
      mergeSha = await sourceControl.mergedSha(pullRequest);
      if (mergeSha === undefined) {
        const head = await sourceControl.mainHead();
        if (head !== proposal.testedOn) {
          if (!current()) return;
          entry.work.delete(key);
          this.options.log(`Main moved to ${head} before ${id} merged; re-testing`);
          this.batch(() => {
            this.dispatch(id, { type: "main_moved", main: { sha: head } });
            this.mainMoved(entry.incident.repository, head);
          });
          return;
        }
        mergeSha = (await sourceControl.mergePullRequest(pullRequest, mergeNote(stage.by)))
          .mergeSha;
        if (mergeSha === undefined) {
          this.options.log(
            `PR #${pullRequest.number} of ${id} is ready for review; waiting for a merge on GitHub`,
          );
          if (current()) {
            const merging = entry.incident as IncidentIn<"merging">;
            this.postToChat(entry, awaitingMergeText(merging, this.options.handles));
          }
          return pullRequest;
        }
      }
    } catch (error) {
      if (!(error instanceof HeadMovedError)) {
        this.finish(entry, key, current, {
          type: "merge_failed",
          reason: `Merge failed: ${oneLine(error)}`,
        });
        return;
      }
      this.options.log(
        `Merge refused for ${id}: head ${error.actual ?? "unknown"} is not the tested ${error.expected}`,
      );
      // The head may be a revision or re-test the server pushed and never saved: the engineer
      // reviews that version instead, and nothing merges that the lens did not show.
      const recovered = await this.recordedPush(entry.incident, stage.accepted.kind, proposal, {
        ...(error.actual === undefined ? {} : { head: error.actual }),
        notice: RECOVERED_NOTICE,
      });
      if (!current()) return;
      entry.work.delete(key);
      this.batch(() => {
        this.dispatch(id, { type: "merge_failed", reason: error.message });
        if (recovered) this.dispatch(id, recovered);
      });
      return;
    }
    const sha = mergeSha;
    if (!current()) return;
    entry.work.delete(key);
    this.batch(() => this.landed(entry, sha));
  }

  /** The accepted proposal is on main: the incident moves on, and every other one hears of it. */
  private landed(entry: Entry, mergeSha: string): void {
    const id = entry.incident.incidentId;
    const now = this.options.now();
    const result = this.dispatch(id, {
      type: "merged",
      at: now,
      mergeSha,
      watchUntil: now + this.options.watch.ms,
    });
    if (!result.ok) return;
    this.mains.set(entry.incident.repository, mergeSha);
    const incidents = [...this.open.values()].map((open) => open.incident);
    const merge = { incidentId: id, repository: entry.incident.repository, mergeSha };
    for (const moved of mainMovedEvents(incidents, merge)) {
      this.dispatch(moved.incidentId, moved.event);
    }
    // The incident that merged learns the new main too, so a rollback tested on it is current.
    if (this.open.has(id)) {
      this.dispatch(id, { type: "main_moved", main: { sha: mergeSha, mergedBy: id } });
    }
  }

  // --- The watch (6.7) -------------------------------------------------------------------

  private watch(entry: Entry, key: string, until: number): () => void {
    let cancelled = false;
    let cancelTimer: (() => void) | undefined;
    const id = entry.incident.incidentId;
    const current = () => !cancelled && !this.stopped && entry.work.has(key);
    const tick = async () => {
      const stage = entry.incident.stage;
      if (!current() || stage.phase !== "watching") return;
      const { metrics } = this.options.ports;
      const issueIds = entry.incident.issues.map((issue) => issue.issueId);
      const graceEnd = stage.merged.mergedAt + this.options.watch.graceMs;
      let total: number;
      let counted: number;
      const askedAt = this.options.now();
      try {
        total = await metrics.eventsSince(issueIds, stage.merged.mergedAt);
        counted = askedAt >= graceEnd ? await metrics.eventsSince(issueIds, graceEnd) : 0;
      } catch (error) {
        this.options.log(`Watch read failed for ${id}`, error);
        schedule();
        return;
      }
      const now = this.options.now();
      const latest = entry.incident.stage;
      if (!current() || latest.phase !== "watching") return;
      entry.sinceMerge ??= { sentry: 0, alertedAt: new Set() };
      entry.sinceMerge.sentry = total;
      const eventsSinceMerge = this.eventsSinceMerge(entry);
      if (counted > 0) {
        this.finish(entry, key, current, { type: "errors_continued", at: now, eventsSinceMerge });
        return;
      }
      if (askedAt >= until) {
        this.finish(entry, key, current, { type: "watch_passed", at: now });
        return;
      }
      if (eventsSinceMerge !== latest.eventsSinceMerge) {
        this.dispatchLater(id, { type: "watch_progress", eventsSinceMerge });
      }
      schedule();
    };
    const schedule = () => {
      if (!current()) return;
      const wait = Math.min(WATCH_POLL_MS, Math.max(0, until - this.options.now()));
      cancelTimer = this.options.setTimer(() => void tick(), wait);
    };
    queueMicrotask(() => void tick());
    return () => {
      cancelled = true;
      cancelTimer?.();
    };
  }

  // --- One-shot effects on entering a phase (6.8) ----------------------------------------

  private enter(entry: Entry, before: Incident): void {
    const incident = entry.incident;
    const { handles } = this.options;
    switch (incident.stage.phase) {
      case "ready": {
        const ready = incident as IncidentIn<"ready">;
        entry.rootCause = ready.stage.rootCause;
        if (entry.readyPinged) return;
        entry.readyPinged = true;
        this.postToChat(
          entry,
          readyText(ready, handles, this.options.phonePage?.(incident.incidentId)),
        );
        return;
      }
      case "watching": {
        const watching = incident as IncidentIn<"watching">;
        entry.sinceMerge = { sentry: 0, alertedAt: new Set() };
        const merged = watching.stage.merged;
        const unchosen = heldProposals(before.stage).filter(
          (held) => held.proposal.pullRequest.number !== merged.proposal.pullRequest.number,
        );
        void this.discard(
          incident.incidentId,
          unchosen.map(branchOf(entry.incident.repository)),
          unchosenNote(incident.incidentId, merged.proposal),
        );
        this.postToChat(entry, watchingText(watching, this.options.watch.ms, handles));
        return;
      }
      case "regressed":
        this.postToChat(
          entry,
          regressedText(
            incident as IncidentIn<"regressed">,
            handles,
            this.options.phonePage?.(incident.incidentId),
          ),
        );
        return;
      case "resolved": {
        const resolved = incident as IncidentIn<"resolved">;
        const watchMs = this.options.watch.ms;
        const firstSeenAt = this.primaryAlert(incident)?.firstSeenAt;
        this.owe(entry, {
          kind: "chat",
          incidentId: incident.incidentId,
          audience: "incidents+status",
          text: resolvedText(resolved, watchMs, handles),
          threads: [],
        });
        this.owe(entry, {
          kind: "post_mortem",
          incident: resolved,
          mttrMs: resolved.stage.resolvedAt - incident.openedAt,
          watchMs,
          ...(firstSeenAt === undefined ? {} : { firstSeenAt }),
          ...(entry.rootCause === undefined ? {} : { rootCause: entry.rootCause }),
        });
        return;
      }
      case "escalated": {
        const escalated = incident as IncidentIn<"escalated">;
        this.owe(entry, {
          kind: "chat",
          incidentId: incident.incidentId,
          audience: "incidents",
          text: escalatedText(escalated, handles),
          threads: [],
        });
        this.oweNeedsHuman(entry, escalated.stage.reason);
        return;
      }
      case "failed":
        this.owe(entry, {
          kind: "chat",
          incidentId: incident.incidentId,
          audience: "incidents",
          text: failedText(incident as IncidentIn<"failed">, handles),
          threads: [],
        });
        this.oweNeedsHuman(entry, "agent_failed");
        return;
      default:
        return;
    }
  }

  /**
   * Leaving the board: every PR it holds is closed and every branch its attempts pushed is
   * deleted, the workshop frees its checkouts, and the incident moves to recent.
   */
  private close(entry: Entry, before: Incident): void {
    const incident = entry.incident;
    const id = incident.incidentId;
    const held = heldProposals(before.stage).map(branchOf(incident.repository));
    void this.discard(
      id,
      held,
      incident.stage.phase === "resolved" ? leftoverNote(id) : rejectionNote(id),
    );
    void this.discard(
      id,
      this.branches.filter(
        (record) =>
          record.incidentId === id && !held.some((target) => target.branch === record.branch),
      ),
      leftoverNote(id),
    );
    for (const cancel of entry.work.values()) cancel();
    entry.work.clear();
    entry.cancelSeries?.();
    this.open.delete(id);
    for (const issue of incident.issues) {
      this.closedIssues.delete(issue.issueId);
      this.closedIssues.set(issue.issueId, id);
    }
    const remaining = [...this.open.values()].map((open) => open.incident);
    const kept = alertsToKeep([...this.alerts.values()], remaining);
    this.alerts.clear();
    for (const alert of kept) this.alerts.set(alert.issueId, alert);
    this.recent = [
      { incidentId: id, service: incident.service, stage: incident.stage as ClosedStage },
      ...this.recent,
    ].slice(0, RECENT_LIMIT);
    this.options.ports.workshop
      .release(id)
      .catch((error) => this.options.log(`Releasing the workshop failed for ${id}`, error));
  }

  /**
   * Closes the PRs from these branches with `note` and deletes the branches. Each is recorded
   * first and forgotten only once GitHub has done it, so an interrupted close is finished at the
   * next start.
   */
  private discard(incidentId: string, targets: BranchTarget[], note: string): Promise<void> {
    if (targets.length === 0) return Promise.resolve();
    const missing = targets.filter(
      (target) => !this.branches.some(isBranch(incidentId, target.branch)),
    );
    if (missing.length > 0) {
      this.branches = [...this.branches, ...missing.map((target) => ({ incidentId, ...target }))];
      if (!this.stopped) this.persist();
    }
    return Promise.all(
      targets.map((target) => this.discardBranch(incidentId, target, note, RETRY_FIRST_MS)),
    ).then(() => {});
  }

  /** Closes the PRs from one recorded branch and deletes it; on failure, tries again later. */
  private discardBranch(
    incidentId: string,
    target: Pick<BranchTarget, "repository" | "branch">,
    note: string,
    retryMs: number,
  ): Promise<void> {
    const { repository, branch } = target;
    const recorded = isBranch(incidentId, branch);
    // Looked up inside the promise: a repository the server no longer has is a failed close.
    return Promise.resolve()
      .then(() => this.options.ports.sourceControlOf(repository).discardBranch(branch, note))
      .then(
        () => {
          this.branches = this.branches.filter((record) => !recorded(record));
          if (!this.stopped) this.persist();
        },
        (error) => {
          this.options.log(
            `Closing ${branch} failed for ${incidentId}; retrying in ${retryMs / 1000} s`,
            error,
          );
          this.retryLater(retryMs, (next) => {
            if (this.branches.some(recorded))
              void this.discardBranch(incidentId, target, note, next);
          });
        },
      );
  }

  /** Runs `attempt` after `delayMs`, unless the server stops first, with the next delay to use. */
  private retryLater(delayMs: number, attempt: (nextDelayMs: number) => void): void {
    if (this.stopped) return;
    const cancel = this.options.setTimer(() => {
      this.retries.delete(cancel);
      if (!this.stopped) attempt(Math.min(delayMs * 2, RETRY_MAX_MS));
    }, delayMs);
    this.retries.add(cancel);
  }

  private oweNeedsHuman(entry: Entry, reason: NeedsHumanReason): void {
    this.owe(entry, {
      kind: "needs_human",
      incident: entry.incident,
      reason,
      ...(entry.rootCause === undefined ? {} : { rootCause: entry.rootCause }),
    });
  }

  /**
   * An effect of closing an incident: kept in the state file, written with the close, until it is
   * done. A chat message goes to the incident's thread as the first post answered it.
   */
  private owe(entry: Entry, effect: OwedEffect): void {
    const owed =
      effect.kind === "chat"
        ? { ...effect, threads: (entry.threadRefs ?? []).map((ref) => ref ?? null) }
        : effect;
    this.owed = [...this.owed, owed];
    void this.settle(owed, effect.kind === "chat" ? entry.threads : undefined);
  }

  /** Does what is owed and forgets it; on failure it stays owed and is tried again later. */
  private async settle(
    effect: OwedEffect,
    threads?: Promise<(string | undefined)[]>,
    retryMs = RETRY_FIRST_MS,
  ): Promise<void> {
    const { chat, incidentLog } = this.options.ports;
    const id = effect.kind === "chat" ? effect.incidentId : effect.incident.incidentId;
    try {
      switch (effect.kind) {
        case "chat": {
          const refs = threads ? await threads : effect.threads.map((ref) => ref ?? undefined);
          const { audience, text } = effect;
          const posted = await Promise.allSettled(
            chat.map((channel, index) => {
              const threadRef = refs[index];
              return channel.post(
                threadRef === undefined ? { audience, text } : { audience, text, threadRef },
              );
            }),
          );
          const failed = posted.find((result) => result.status === "rejected");
          if (failed) throw failed.reason;
          break;
        }
        case "post_mortem": {
          const { kind: _kind, incident, ...details } = effect;
          await incidentLog.writePostMortem(incident as IncidentIn<"resolved">, details);
          break;
        }
        case "needs_human": {
          const { incident, reason, rootCause } = effect;
          await incidentLog.markNeedsHuman(incident, {
            reason,
            ...(rootCause === undefined ? {} : { rootCause }),
          });
          break;
        }
      }
    } catch (error) {
      this.options.log(
        `${OWED_LABEL[effect.kind]} failed for ${id}; retrying in ${retryMs / 1000} s`,
        error,
      );
      this.retryLater(retryMs, (next) => {
        if (this.owed.includes(effect)) void this.settle(effect, threads, next);
      });
      return;
    }
    this.owed = this.owed.filter((known) => known !== effect);
    if (!this.stopped) this.persist();
  }

  private refreshSeries(entry: Entry): void {
    const id = entry.incident.incidentId;
    const issueIds = entry.incident.issues.map((issue) => issue.issueId);
    this.options.ports.metrics
      .errorRateSeries(issueIds)
      .then(
        (errorRateSeries) => {
          const known = this.open.get(id)?.incident.errorRateSeries;
          if (known && errorRateSeries.join() !== known.join()) {
            this.dispatchLater(id, { type: "annotated", errorRateSeries });
          }
        },
        (error) => this.options.log(`Error series failed for ${id}`, error),
      )
      .finally(() => {
        if (this.stopped || this.open.get(id) !== entry) return;
        entry.cancelSeries = this.options.setTimer(
          () => this.refreshSeries(entry),
          SERIES_REFRESH_MS,
        );
      });
  }

  /** Posts the first message of the incident's thread on every chat channel. */
  private postFirst(entry: Entry, text: string): Promise<(string | undefined)[]> {
    const id = entry.incident.incidentId;
    return Promise.all(
      this.options.ports.chat.map((channel) =>
        channel.post({ audience: "incidents", text }).then(
          ({ threadRef }) => threadRef,
          (error) => {
            this.options.log(`Chat post failed for ${id}`, error);
            return undefined;
          },
        ),
      ),
    ).then((threadRefs) => {
      entry.threadRefs = threadRefs;
      if (!this.stopped && this.open.get(id) === entry) this.persist();
      return threadRefs;
    });
  }

  private postToChat(entry: Entry, text: string): void {
    const id = entry.incident.incidentId;
    const audience = "incidents";
    void entry.threads.then((threads) =>
      Promise.all(
        this.options.ports.chat.map((chat, index) => {
          const threadRef = threads[index];
          return chat
            .post(threadRef === undefined ? { audience, text } : { audience, text, threadRef })
            .catch((error) => this.options.log(`Chat post failed for ${id}`, error));
        }),
      ),
    );
  }

  private persist(): void {
    const entries = [...this.open.values()];
    const incidents = entries.map((entry) => entry.incident);
    this.options.state.save({
      version: 3,
      nextIncidentNumber: this.nextNumber,
      incidents,
      alerts: alertsToKeep([...this.alerts.values()], incidents),
      recent: this.recent,
      notes: entries.flatMap(({ incident, rootCause, threadRefs }) =>
        rootCause === undefined && threadRefs === undefined
          ? []
          : [
              {
                incidentId: incident.incidentId,
                ...(rootCause === undefined ? {} : { rootCause }),
                ...(threadRefs === undefined
                  ? {}
                  : { threads: threadRefs.map((ref) => ref ?? null) }),
              },
            ],
      ),
      closedIssues: [...this.closedIssues]
        .reverse()
        .slice(0, CLOSED_ISSUES_LIMIT)
        .map(([issueId, incidentId]) => ({ issueId, incidentId })),
      branches: this.branches,
      owed: this.owed,
    });
  }

  private broadcast(): void {
    const message = this.board();
    for (const listener of this.subscribers) listener(message);
  }
}
