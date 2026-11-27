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
  mainMovedEvents,
  type Proposal,
  type ProposalKind,
  type PullRequest,
  pendingWork,
  type RecentIncident,
  restoreAfterRestart,
  type Stage,
  severityOf,
  type TransitionResult,
  transition,
  type Work,
  workKey,
} from "@oncall-hud/protocol";
import {
  escalatedText,
  failedText,
  type Handles,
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
import { type ChatAudience, HeadMovedError, type NeedsHumanReason, type Ports } from "./ports";
import { NOT_ACTIVE, refusal } from "./refusals";
import type { StateStore } from "./state";
import type { WorkContext } from "./workshop";

export type VoiceTweak = Extract<ClientMessage, { type: "VOICE_TWEAK" }>;
export type CommandResult =
  | { ok: true }
  | { ok: false; code: string; message: string; incidentId?: string };
/** What an alert did: opened an incident, counted again on one, or joined one by its group. */
export type IntakeResult = { incidentId: string; outcome: "opened" | "seen" | "joined" };
export type Logger = (message: string, error?: unknown) => void;

export interface IncidentServiceOptions {
  ports: Ports;
  services: string[];
  handles: Handles;
  /** owner/name of the repository every incident's fix goes to. */
  repository: string;
  maxAgents: number;
  watch: { ms: number; graceMs: number };
  now: () => number;
  /** Holds the open incidents and the next incident number across restarts. */
  state: StateStore;
  setTimer: (fn: () => void, ms: number) => () => void;
  log: Logger;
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

export const NOT_UNDERSTOOD = "Didn't catch that. Hold and speak again.";
const RECENT_LIMIT = 10;
// Sentry ingests with a delay, so the newest minute fills in after the alert arrives.
export const SERIES_REFRESH_MS = 20_000;
/** How often the watch after a merge asks for the incident's events. */
export const WATCH_POLL_MS = 5_000;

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
  const slot =
    stage.phase === "ready"
      ? kind === "fix"
        ? stage.fix
        : kind === "revert"
          ? stage.revert
          : undefined
      : stage.phase === "regressed" && kind === "rollback"
        ? stage.rollback
        : undefined;
  return slot && "proposal" in slot ? slot.proposal : undefined;
}

/**
 * The incident as the workshop needs it: with the stage the engineer decided on, so work that
 * goes on under an undo window or a merge sees the ready or regressed stage it belongs to.
 */
function forWork(incident: Incident): Incident {
  return { ...incident, stage: decisionStage(incident.stage) };
}

/** Every PR a stage's proposals hold, which closing the incident must close. */
function openPullRequests(stage: Stage): PullRequest[] {
  const decided = decisionStage(stage);
  const kinds: ProposalKind[] =
    decided.phase === "ready"
      ? ["fix", "revert"]
      : decided.phase === "regressed"
        ? ["rollback"]
        : [];
  const holder = { stage } as Incident;
  return kinds.flatMap((kind) => {
    const proposal = slotProposal(holder, kind);
    return proposal ? [proposal.pullRequest] : [];
  });
}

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
  private branches: BranchRecord[];
  private readonly subscribers = new Set<(message: BoardMessage) => void>();
  /** Per repository: merges, and reads of main that may move incidents, run one at a time. */
  private readonly mainLocks = new Map<string, Promise<void>>();
  private recent: RecentIncident[];
  private nextNumber: number;
  /** Main of the repository as the server last read it or merged it. */
  private main: string | undefined;
  private depth = 0;
  private stopped = false;

  constructor(private readonly options: IncidentServiceOptions) {
    const state = options.state.load();
    this.nextNumber = state.nextIncidentNumber;
    this.recent = state.recent;
    this.branches = state.branches;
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
  }

  /**
   * Resumes the stored incidents (PLAN-2.md 6.9): each is restored, main is read and a push made
   * while the server was down is dispatched, then their work restarts and queued ones start.
   */
  async start(): Promise<void> {
    for (const entry of this.open.values()) {
      entry.incident = restoreAfterRestart(entry.incident);
      if (entry.threadRefs?.some((ref) => ref !== undefined)) {
        this.postToChat(entry, "incidents", resumedText(entry.incident));
      } else {
        entry.threads = this.postFirst(entry, restartedText(entry.incident));
      }
      this.refreshSeries(entry);
      this.options.log(`restored ${entry.incident.incidentId} (${entry.incident.stage.phase})`);
    }
    const landed = await this.mergedWhileDown();
    const head = await this.readMain();
    this.batch(() => {
      for (const [entry, mergeSha] of landed) this.landed(entry, mergeSha, true);
      if (head !== undefined) this.mainMoved(head);
      for (const entry of this.open.values()) this.reconcile(entry);
      this.startAgents();
    });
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
        const mergeSha = await this.options.ports.sourceControl.mergedSha(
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
      incidents: inbox(incidents),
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
          lastSeenAt: alert.firstSeenAt ?? now,
        });
        this.errorsAfterMerge(id, alert.firstSeenAt ?? now, now);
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
        this.errorsAfterMerge(id, alert.firstSeenAt ?? now, now);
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
    const incident: Incident = {
      incidentId,
      service: alert.service,
      severity: severityOf(alert.level),
      repository: this.options.repository,
      groupKey: key,
      issues: [issueFrom(alert, now)],
      errorRateSeries: [],
      openedAt: now,
      ...(this.main === undefined ? {} : { main: { sha: this.main } }),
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
    const waiting = entry.incident.stage.phase === "queued";
    entry.threads = this.postFirst(entry, triageText(incident, alert, waiting));
    this.options.ports.incidentLog.createIncident(incident).then(
      ({ pageId }) => this.dispatchLater(id, { type: "annotated", notionIncidentPageId: pageId }),
      (error) => this.options.log(`Incident log row failed for ${id}`, error),
    );
    entry.runbookSearched = this.options.ports.runbooks
      .search(`${alert.title} ${alert.culprit}`.trim())
      .then(
        ([match]) => {
          if (!match || this.open.get(id)?.incident.runbook) return;
          this.dispatchLater(id, {
            type: "annotated",
            runbook: { ...match, checkedSteps: [] },
          });
        },
        (error) => this.options.log(`Runbook search failed for ${id}`, error),
      );
    this.refreshSeries(entry);
  }

  // --- Commands --------------------------------------------------------------------------

  command(command: IncidentCommand): CommandResult {
    const entry = this.open.get(command.incidentId);
    if (!entry) {
      return {
        ok: false,
        code: "unknown_incident",
        message: NOT_ACTIVE,
        incidentId: command.incidentId,
      };
    }
    const before = entry.incident;
    const result = this.batch(() =>
      this.dispatch(command.incidentId, commandEvent(command, this.options.now())),
    );
    if (result.ok) return { ok: true };
    const code = result.error.code === "not_acceptable" ? "not_acceptable" : "illegal_command";
    const message =
      result.error.code === "not_acceptable" ? result.error.reason : refusal(command, before);
    return { ok: false, code, message, incidentId: command.incidentId };
  }

  /** Transcribes a spoken tweak and starts it if the fix can still be revised when the words arrive. */
  async voiceTweak(command: VoiceTweak): Promise<CommandResult> {
    const incidentId = command.incidentId;
    const refused = (): CommandResult => {
      const entry = this.open.get(incidentId);
      return entry
        ? {
            ok: false,
            code: "illegal_command",
            message: refusal(command, entry.incident),
            incidentId,
          }
        : { ok: false, code: "unknown_incident", message: NOT_ACTIVE, incidentId };
    };
    if (!this.revisable(incidentId)) return refused();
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
    if (!this.revisable(incidentId)) return refused();
    this.batch(() =>
      this.dispatch(incidentId, {
        type: "revise_requested",
        instruction: transcript,
        via: "voice",
      }),
    );
    return { ok: true };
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
    else this.close(entry);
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

  /** Main moved to `sha`: every open incident that does not know it yet hears of it. */
  private mainMoved(sha: string): void {
    this.main = sha;
    for (const entry of [...this.open.values()]) {
      if (entry.incident.repository !== this.options.repository) continue;
      if (entry.incident.main?.sha === sha) continue;
      this.dispatch(entry.incident.incidentId, { type: "main_moved", main: { sha } });
    }
  }

  private async readMain(): Promise<string | undefined> {
    try {
      return await this.options.ports.sourceControl.mainHead();
    } catch (error) {
      this.options.log("Reading main failed", error);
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
    if (testedOn === this.main) return Promise.resolve();
    return this.withMain(repository, async () => {
      const head = await this.readMain();
      if (head !== undefined && head !== this.main) this.dispatchMain(head);
    });
  }

  private dispatchMain(sha: string): void {
    if (this.stopped) return;
    this.batch(() => this.mainMoved(sha));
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
        return this.job(entry, key, (context) => this.diagnose(entry, key, context));
      case "revise":
        return this.job(entry, key, (context) => this.revise(entry, key, work, context));
      case "prepare":
        return this.job(entry, key, (context) =>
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
        return this.job(entry, key, (context) =>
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

  /** Runs one workshop call; its result counts only while this work is still the running one. */
  private job(
    entry: Entry,
    key: string,
    body: (context: WorkContext & { current: () => boolean }) => Promise<void>,
  ): () => void {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && !this.stopped;
    const id = entry.incident.incidentId;
    const context = {
      signal: controller.signal,
      current,
      onStep: (step: Parameters<WorkContext["onStep"]>[0]) => {
        if (current() && entry.incident.stage.phase === "diagnosing") {
          this.dispatchLater(id, { type: "progress", step });
        }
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

  private async diagnose(
    entry: Entry,
    key: string,
    context: WorkContext & { current: () => boolean },
  ): Promise<void> {
    // The workshop shows the agent the runbook the incident carries, so the search goes first.
    await entry.runbookSearched;
    if (!context.current()) return;
    const { incident } = entry;
    const alert = this.alerts.get(incident.issues[0]?.issueId ?? "");
    const failed = (reason: string): IncidentEvent => ({
      type: "agent_failed",
      reason,
      at: this.options.now(),
    });
    if (!alert) {
      this.finish(entry, key, context.current, failed("The alert behind the incident was lost"));
      return;
    }
    let diagnosed: Awaited<ReturnType<Ports["workshop"]["diagnose"]>>;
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

  private async revise(
    entry: Entry,
    key: string,
    work: Extract<Work, { kind: "revise" }>,
    context: WorkContext & { current: () => boolean },
  ): Promise<void> {
    const id = entry.incident.incidentId;
    let proposal: Proposal;
    try {
      proposal = await this.options.ports.workshop.revise(
        { incident: forWork(entry.incident), instruction: work.instruction },
        context,
      );
    } catch (error) {
      this.finish(entry, key, context.current, {
        type: "proposal_failed",
        proposal: "fix",
        reason: oneLine(error),
        at: this.options.now(),
      });
      return;
    }
    if (!context.current()) return;
    await this.catchUpMain(entry.incident.repository, proposal.testedOn);
    const result = this.finish(entry, key, context.current, {
      type: "proposal_ready",
      proposal: "fix",
      value: proposal,
      at: this.options.now(),
    });
    if (result?.ok) {
      this.postToChat(
        entry,
        "incidents",
        tweakedText(work.instruction, proposal, this.options.handles),
      );
    } else if (result) {
      this.options.log(`The revision of ${id} arrived when the fix could not take it`);
    }
  }

  /** A revert, rollback or re-test: the workshop's result becomes the slot's next state. */
  private async mechanical(
    entry: Entry,
    key: string,
    kind: ProposalKind,
    current: () => boolean,
    call: () => Promise<Proposal>,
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
    if (result && !result.ok) {
      this.options.log(
        `The ${kind} of ${entry.incident.incidentId} arrived when it could not land`,
      );
    }
  }

  // --- Merging, one at a time per repository (6.6) ---------------------------------------

  private merge(entry: Entry, key: string): () => void {
    let cancelled = false;
    const current = () => !cancelled && !this.stopped && entry.work.has(key);
    this.withMain(entry.incident.repository, async () => {
      if (current()) await this.mergeNow(entry, key, current);
    }).catch((error) => this.options.log(`Merging ${entry.incident.incidentId} failed`, error));
    return () => {
      cancelled = true;
    };
  }

  private async mergeNow(entry: Entry, key: string, current: () => boolean): Promise<void> {
    const stage = entry.incident.stage;
    if (stage.phase !== "merging") return;
    const id = entry.incident.incidentId;
    const { sourceControl } = this.options.ports;
    const proposal = acceptedProposal(stage);
    const pullRequest = proposal.pullRequest;
    let mergeSha: string | undefined;
    let movesMain = true;
    try {
      // After a restart the merge may already have happened before the crash.
      mergeSha = await sourceControl.mergedSha(pullRequest);
      if (mergeSha === undefined) {
        const head = await sourceControl.mainHead();
        if (head !== proposal.testedOn) {
          if (!current()) return;
          entry.work.delete(key);
          this.options.log(`Main moved to ${head} before ${id} merged; re-testing`);
          if (this.stopped) return;
          this.batch(() => {
            this.dispatch(id, { type: "main_moved", main: { sha: head } });
            this.mainMoved(head);
          });
          return;
        }
        const merged = await sourceControl.mergePullRequest(pullRequest);
        mergeSha = merged.mergeSha;
        if (mergeSha === undefined) {
          // ACCEPT_MODE=ready: the PR is only marked ready, so main did not move.
          mergeSha = pullRequest.headSha;
          movesMain = false;
        }
      }
    } catch (error) {
      if (error instanceof HeadMovedError) {
        this.options.log(
          `Merge refused for ${id}: head ${error.actual ?? "unknown"} is not the tested ${error.expected}`,
        );
      }
      this.finish(entry, key, current, {
        type: "merge_failed",
        reason: error instanceof HeadMovedError ? error.message : `Merge failed: ${oneLine(error)}`,
      });
      return;
    }
    const sha = mergeSha;
    if (!current()) return;
    entry.work.delete(key);
    this.batch(() => this.landed(entry, sha, movesMain));
  }

  /** The accepted proposal is on main: the incident moves on, and every other one hears of it. */
  private landed(entry: Entry, mergeSha: string, movesMain: boolean): void {
    const id = entry.incident.incidentId;
    const now = this.options.now();
    const result = this.dispatch(id, {
      type: "merged",
      at: now,
      mergeSha,
      watchUntil: now + this.options.watch.ms,
    });
    if (!result.ok || !movesMain) return;
    this.main = mergeSha;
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
    let stopped = false;
    let cancelTimer: (() => void) | undefined;
    const id = entry.incident.incidentId;
    const current = () => !stopped && !this.stopped && entry.work.has(key);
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
      stopped = true;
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
        this.postToChat(entry, "incidents", readyText(ready, handles));
        return;
      }
      case "watching": {
        const watching = incident as IncidentIn<"watching">;
        entry.sinceMerge = { sentry: 0, alertedAt: new Set() };
        const merged = watching.stage.merged;
        for (const pullRequest of openPullRequests(before.stage)) {
          if (pullRequest.number === merged.proposal.pullRequest.number) continue;
          this.closePullRequest(
            incident,
            pullRequest,
            unchosenNote(incident.incidentId, merged.proposal),
          );
        }
        this.postToChat(entry, "incidents", watchingText(watching, this.options.watch.ms, handles));
        return;
      }
      case "regressed":
        this.postToChat(
          entry,
          "incidents",
          regressedText(incident as IncidentIn<"regressed">, handles),
        );
        return;
      case "resolved": {
        const resolved = incident as IncidentIn<"resolved">;
        const watchMs = this.options.watch.ms;
        this.postToChat(entry, "incidents+status", resolvedText(resolved, watchMs, handles));
        const firstSeenAt = this.alerts.get(incident.issues[0]?.issueId ?? "")?.firstSeenAt;
        this.options.ports.incidentLog
          .writePostMortem(resolved, {
            mttrMs: resolved.stage.resolvedAt - incident.openedAt,
            watchMs,
            ...(firstSeenAt === undefined ? {} : { firstSeenAt }),
            ...(entry.rootCause === undefined ? {} : { rootCause: entry.rootCause }),
          })
          .catch((error) =>
            this.options.log(`Post-mortem failed for ${incident.incidentId}`, error),
          );
        return;
      }
      case "escalated": {
        const escalated = incident as IncidentIn<"escalated">;
        for (const pullRequest of openPullRequests(before.stage)) {
          if (escalated.stage.rollback?.proposal.pullRequest.number === pullRequest.number)
            continue;
          this.closePullRequest(incident, pullRequest, rejectionNote(incident.incidentId));
        }
        this.postToChat(entry, "incidents", escalatedText(escalated, handles));
        this.markNeedsHuman(entry, escalated.stage.reason);
        return;
      }
      case "failed":
        for (const pullRequest of openPullRequests(before.stage)) {
          this.closePullRequest(incident, pullRequest, rejectionNote(incident.incidentId));
        }
        this.postToChat(entry, "incidents", failedText(incident as IncidentIn<"failed">, handles));
        this.markNeedsHuman(entry, "agent_failed");
        return;
      default:
        return;
    }
  }

  /** Leaving the board: the workshop frees its checkouts, the incident moves to recent. */
  private close(entry: Entry): void {
    const incident = entry.incident;
    const id = incident.incidentId;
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

  private closePullRequest(incident: Incident, pullRequest: PullRequest, note: string): void {
    this.options.ports.sourceControl
      .discardBranch(pullRequest.branch, note)
      .catch((error) =>
        this.options.log(
          `Closing PR #${pullRequest.number} failed for ${incident.incidentId}`,
          error,
        ),
      );
  }

  private markNeedsHuman(entry: Entry, reason: NeedsHumanReason): void {
    const { incident } = entry;
    this.options.ports.incidentLog
      .markNeedsHuman(incident, {
        reason,
        ...(entry.rootCause === undefined ? {} : { rootCause: entry.rootCause }),
      })
      .catch((error) =>
        this.options.log(`Marking needs-human failed for ${incident.incidentId}`, error),
      );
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

  private postToChat(entry: Entry, audience: ChatAudience, text: string): void {
    const id = entry.incident.incidentId;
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
    });
  }

  private broadcast(): void {
    const message = this.board();
    for (const listener of this.subscribers) listener(message);
  }
}
