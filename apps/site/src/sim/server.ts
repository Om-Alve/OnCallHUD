// The server half of the simulation: the real IncidentService over the fake ports the server's
// own tests and fake mode use, with each port wrapped so the activity feed can tell what it did.
// Client messages come in as the JSON frames the plugin would put on its socket and are handled
// as apps/server/src/server.ts handles them.
import {
  acceptedProposal,
  type BoardMessage,
  type ClientMessage,
  type DeviceIdentity,
  type Incident,
  type Proposal,
  parseClientMessage,
  type ServerMessage,
} from "@oncall-hud/protocol";
import { DEFAULT_HANDLES } from "../../../server/src/chat-text";
import {
  createFakePorts,
  FAKE_REPOSITORY,
  type FakePorts,
  type FakeSourceControl,
  FakeTranscriber,
} from "../../../server/src/fakes";
import { IncidentService } from "../../../server/src/incident-service";
import { type Block, plainText } from "../../../server/src/notion/blocks";
import { postMortemBlocks } from "../../../server/src/notion/post-mortem";
import type {
  ChatChannel,
  IncidentLog,
  Ports,
  Runbooks,
  SourceControl,
  Transcriber,
} from "../../../server/src/ports";
import { repositories } from "../../../server/src/repositories";
import type { WorkContext, Workshop } from "../../../server/src/workshop";
import type { ActivityExtra, ActivityLog } from "./activity";
import type { ActivitySource, IncidentSummary } from "./contract";
import type { Crash } from "./crashes";
import { ensureBuffer } from "./shims/buffer";
import { MemoryStateStore } from "./shims/server-state";
import type { Timers } from "./timers";

/** The paired glasses every command is stamped with, as the server stamps a socket's device. */
export const DEMO_DEVICE: DeviceIdentity = { deviceId: "demo-g2", name: "Demo G2" };

export interface ServerSettings {
  stepMs: number;
  watch: { ms: number; graceMs: number };
  maxAgents: number;
  /** The sentence the transcriber hears, read at each voice tweak. */
  transcript: () => string;
}

const short = (sha: string) => sha.slice(0, 7);

function testsLine(proposal: Proposal): string {
  const { tests } = proposal;
  return tests.kind === "counted"
    ? `${tests.passed}/${tests.total} tests passed`
    : `${tests.command} passed`;
}

/** The path of a stack frame from the service's root, without the host's directories. */
function framePath(file: string, service: string): string {
  const marker = `/${service}/`;
  const index = file.lastIndexOf(marker);
  return index === -1 ? file : file.slice(index + marker.length);
}

const INCIDENT_ID = /INC-\d+/;

/** Notion blocks as plain lines: the server's own plainText, without its block-type labels and
 * with each link shown as its text. */
function readableBlocks(blocks: Block[]): string {
  let number = 0;
  return blocks
    .map((block) => {
      const line = plainText(block)
        .replace(/^[a-z_0-9]+: /, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
      number = block.type === "numbered_list_item" ? number + 1 : 0;
      if (block.type.startsWith("heading")) return `\n${line}`;
      if (block.type === "bulleted_list_item") return `• ${line}`;
      if (block.type === "numbered_list_item") return `${number}. ${line}`;
      return line;
    })
    .join("\n")
    .trim();
}

const ESCALATED: Record<string, string> = {
  rejected: "the proposals were rejected on the glasses",
  rolled_back: "the merge was rolled back",
  kept_after_regression: "the merge was kept although errors continued",
};

export class SimServer {
  readonly service: IncidentService;
  readonly ready: Promise<void>;
  private readonly fakes: FakePorts;
  private started = false;
  private alive = true;
  /** The incident the alert being taken in belongs to, once receiveAlert says. */
  private intake: { incidentId?: string } = {};
  /** The incident of the voice tweak being transcribed. */
  private listeningFor: string | undefined;
  /** The incident each Slack thread belongs to, by the thread reference its first post got. */
  private readonly threads = new Map<string, string>();
  /** What the feed last saw of each incident: its phase and notice, or "closed". */
  private readonly seen = new Map<string, { phase: string; notice?: string | undefined }>();
  private readonly known = new Map<string, { title: string; openedAt: number }>();
  private board: BoardMessage;
  private summaries: IncidentSummary[] = [];

  constructor(
    private readonly settings: ServerSettings,
    private readonly crashes: readonly Crash[],
    private readonly activity: ActivityLog,
    private readonly timers: Timers,
    onBoard: (board: BoardMessage) => void,
  ) {
    this.fakes = createFakePorts({ stepMs: settings.stepMs });
    const sourceControl = this.observeSourceControl(this.fakes.sourceControl);
    const ports: Ports = {
      workshop: this.observeWorkshop(this.fakes.workshop),
      sourceControlOf: () => sourceControl,
      chat: this.fakes.chat.map((channel) => this.observeChat(channel)),
      incidentLog: this.observeIncidentLog(this.fakes.incidentLog),
      runbooks: this.observeRunbooks(this.fakes.runbooks),
      metrics: this.fakes.metrics,
      transcriber: this.observeTranscriber(),
    };
    this.service = new IncidentService({
      ports,
      services: [...new Set(crashes.map((crash) => crash.alert.service))],
      handles: DEFAULT_HANDLES,
      repositories: repositories(FAKE_REPOSITORY),
      maxAgents: settings.maxAgents,
      watch: settings.watch,
      now: Date.now,
      state: new MemoryStateStore(),
      setTimer: (fn, ms) => timers.set(fn, ms),
      log: () => {},
    });
    this.board = this.service.board();
    this.service.subscribe((board) => {
      if (!this.alive) return;
      this.board = board;
      this.observe(board);
      onBoard(board);
    });
    this.ready = this.service.start().then(() => {
      this.started = true;
    });
  }

  stop(): void {
    this.alive = false;
    this.service.stop();
  }

  incidents(): IncidentSummary[] {
    return this.summaries;
  }

  /** An incident is being watched after its merge. */
  canRegress(): boolean {
    return this.board.incidents.some((incident) => incident.stage.phase === "watching");
  }

  // --- The demo app and Sentry --------------------------------------------------------------

  crash(crash: Crash, again = false): void {
    if (!this.alive) return;
    if (!this.started) {
      void this.ready.then(() => this.crash(crash, again));
      return;
    }
    const { alert } = crash;
    const top = alert.stack?.find((frame) => frame.inApp);
    const where = top
      ? `at ${top.function} (${framePath(top.file, alert.service)}:${top.line})`
      : undefined;
    this.log(
      "app",
      again
        ? `${alert.service} is still crashing on ${alert.culprit}`
        : `${alert.service} crashed on ${alert.culprit}`,
      { detail: [alert.title, where].filter(Boolean).join("\n"), code: true },
    );
    const now = Date.now();
    this.fakes.metrics.record(alert.issueId, now);
    this.log("sentry", `Sentry alert: ${alert.title}`, {
      detail: [
        `Issue ${alert.issueId} in ${alert.service}${alert.release ? `, release ${alert.release}` : ""}`,
        alert.issueUrl,
      ].join("\n"),
    });
    this.intake = {};
    const intake = this.intake;
    const result = this.service.receiveAlert(alert);
    intake.incidentId = result.incidentId;
    const id = result.incidentId;
    if (result.outcome === "joined") {
      this.log(
        "server",
        `The new issue joined ${id}: it was thrown in the same function of the same release`,
        { incidentId: id },
      );
    } else if (result.outcome === "seen") {
      this.log("server", `Counted one more event on ${id}`, { incidentId: id });
    }
  }

  /**
   * The app keeps crashing after a watched incident's merge: one crash now and, while the grace
   * period runs, one more as it ends, so the watch counts errors after the grace and regresses.
   */
  errorsAfterMerge(): boolean {
    const watched = this.board.incidents.find((incident) => incident.stage.phase === "watching");
    if (watched === undefined || watched.stage.phase !== "watching") return false;
    const crash = this.crashOf(watched);
    if (crash === undefined) return false;
    this.crash(crash, true);
    const graceEnd = watched.stage.merged.mergedAt + this.settings.watch.graceMs;
    const wait = graceEnd - Date.now();
    if (wait >= 0) {
      this.timers.set(() => {
        const still = this.board.incidents.find((i) => i.incidentId === watched.incidentId);
        if (this.alive && still?.stage.phase === "watching") this.crash(crash, true);
      }, wait + 1);
    }
    return true;
  }

  private crashOf(incident: Incident): Crash | undefined {
    const issues = new Set(incident.issues.map((issue) => issue.issueId));
    return this.crashes.find((crash) => issues.has(crash.alert.issueId));
  }

  // --- The glasses' socket ------------------------------------------------------------------

  /** One frame from the glasses, handled as the server's /ws/hud handler does. */
  receive(frame: string, reply: (message: ServerMessage) => void): void {
    if (!this.alive) return;
    let data: unknown;
    try {
      data = JSON.parse(frame);
    } catch {
      reply({ type: "ERROR", code: "bad_frame", message: "Frame is not JSON" });
      return;
    }
    const parsed = parseClientMessage(data);
    if (!parsed.ok) {
      reply({ type: "ERROR", code: "bad_frame", message: parsed.error });
      return;
    }
    if (parsed.message.type === "SYNC") {
      reply(this.service.board());
      return;
    }
    // The identity is the socket's, whatever the frame claims.
    const command = { ...parsed.message, device: DEMO_DEVICE };
    this.logCommand(command);
    if (command.type === "VOICE_TWEAK") {
      const { incidentId, take } = command;
      ensureBuffer();
      this.listeningFor = incidentId;
      void this.service.voiceTweak(command).then((heard) => {
        if (!this.alive) return;
        if (heard.ok) {
          reply({ type: "TRANSCRIPT", incidentId, take, transcript: heard.transcript });
          return;
        }
        this.log("server", `Refused: ${heard.message}`, { incidentId });
        reply({ type: "ERROR", code: heard.code, message: heard.message, incidentId });
      });
      return;
    }
    const result = this.service.command(command);
    if (result.ok) return;
    this.log("server", `Refused: ${result.message}`, { incidentId: result.incidentId });
    reply({
      type: "ERROR",
      code: result.code,
      message: result.message,
      incidentId: result.incidentId,
    });
  }

  private logCommand(command: Exclude<ClientMessage, { type: "SYNC" }>): void {
    const id = command.incidentId;
    const incident = this.board.incidents.find((i) => i.incidentId === id);
    switch (command.type) {
      case "ACCEPT": {
        const pr = incident ? this.proposalOf(incident, command.proposal) : undefined;
        const which = pr ? ` (PR #${pr.pullRequest.number})` : "";
        this.log("glasses", `Accepted the ${command.proposal}${which} with a 2 s hold`, {
          incidentId: id,
        });
        return;
      }
      case "UNDO_ACCEPT":
        this.log("glasses", "Undo pressed during the 3 s window", { incidentId: id });
        return;
      case "REJECT":
        this.log(
          "glasses",
          incident?.stage.phase === "regressed"
            ? "Kept the merge and dropped the rollback"
            : "Rejected the proposals",
          { incidentId: id },
        );
        return;
      case "TWEAK_TEXT":
        this.log("glasses", `Confirmed the voice tweak: "${command.instruction}"`, {
          incidentId: id,
        });
        return;
      case "VOICE_TWEAK": {
        const bytes = (command.pcmBase64.length / 4) * 3;
        const seconds = (bytes / 2 / command.sampleRate).toFixed(1);
        this.log("glasses", `Sent a ${seconds} s recording from the microphone`, {
          incidentId: id,
        });
        return;
      }
    }
  }

  private proposalOf(incident: Incident, kind: string): Proposal | undefined {
    const stage = incident.stage;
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

  // --- What the boards say ------------------------------------------------------------------

  private observe(board: BoardMessage): void {
    for (const incident of board.incidents) {
      const id = incident.incidentId;
      this.known.set(id, { title: incident.issues[0]?.title ?? "", openedAt: incident.openedAt });
      const before = this.seen.get(id);
      const phase = incident.stage.phase;
      const notice =
        incident.stage.phase === "ready" || incident.stage.phase === "regressed"
          ? incident.stage.notice
          : undefined;
      this.seen.set(id, { phase, notice });
      if (before === undefined) this.opened(incident);
      else if (before.phase !== phase) this.entered(incident, before.phase);
      if (notice !== undefined && notice !== before?.notice) {
        this.log("server", `${id}: ${notice}`, { incidentId: id });
      }
    }
    for (const recent of board.recent) {
      const id = recent.incidentId;
      const before = this.seen.get(id);
      if (before === undefined || before.phase === "closed") continue;
      this.seen.set(id, { phase: "closed" });
      const stage = recent.stage;
      const title =
        stage.phase === "resolved"
          ? `${id} resolved: no errors for ${this.settings.watch.ms / 1000} s after the merge`
          : stage.phase === "escalated"
            ? `${id} escalated to the backup on-call: ${ESCALATED[stage.reason] ?? stage.reason}`
            : `${id} failed: ${stage.reason}`;
      this.log("server", title, { incidentId: id });
    }
    this.summarize(board);
  }

  private opened(incident: Incident): void {
    const id = incident.incidentId;
    this.log("server", `Opened ${id} for ${incident.service}`, {
      incidentId: id,
      detail: incident.issues[0]?.title,
    });
    if (incident.stage.phase === "queued") {
      this.log(
        "server",
        `${id} waits in the queue: all ${this.settings.maxAgents} agents are busy`,
        { incidentId: id },
      );
    }
  }

  private entered(incident: Incident, from: string): void {
    const id = incident.incidentId;
    const say = (title: string) => this.log("server", title, { incidentId: id });
    const stage = incident.stage;
    switch (stage.phase) {
      case "diagnosing":
        say(`An agent came free for ${id}`);
        return;
      case "ready":
        if (from === "diagnosing") say(`${id} is on the glasses, waiting for a decision`);
        else if (from === "undo_window") say(`The accept was undone; ${id} waits for a decision`);
        else say(`${id} is back to the decision`);
        return;
      case "undo_window":
        say(
          `${stage.by?.name ?? "The glasses"} accepted the ${stage.accepted.kind}; it merges in 3 s unless undone`,
        );
        return;
      case "merging":
        say(`Merging the ${stage.accepted.kind} of ${id}`);
        return;
      case "watching": {
        const { ms, graceMs } = this.settings.watch;
        say(
          `Watching ${incident.service}'s errors for ${ms / 1000} s after the merge (the first ${graceMs / 1000} s are a grace period)`,
        );
        return;
      }
      case "regressed":
        if (from === "watching") {
          say(
            `Errors continued after the merge: ${id} regressed with ${stage.eventsSinceMerge} since the merge, and a rollback is being prepared`,
          );
        } else {
          say(`${id} is back to the rollback decision`);
        }
        return;
      default:
        return;
    }
  }

  private summarize(board: BoardMessage): void {
    const next: IncidentSummary[] = [
      ...board.incidents.map((incident) => ({
        incidentId: incident.incidentId,
        service: incident.service,
        phase: incident.stage.phase,
        title: incident.issues[0]?.title ?? "",
        openedAt: incident.openedAt,
        open: true,
      })),
      ...board.recent.map((recent) => ({
        incidentId: recent.incidentId,
        service: recent.service,
        phase: recent.stage.phase,
        title: this.known.get(recent.incidentId)?.title ?? "",
        openedAt: this.known.get(recent.incidentId)?.openedAt ?? 0,
        open: false,
      })),
    ];
    if (JSON.stringify(next) !== JSON.stringify(this.summaries)) this.summaries = next;
  }

  // --- The ports, observed --------------------------------------------------------------------

  private log(source: ActivitySource, title: string, extra?: ActivityExtra): void {
    if (this.alive) this.activity.add(source, title, extra);
  }

  private logPullRequest(
    incidentId: string,
    proposal: Proposal,
    how: "opened" | "revised" | "retested",
  ): void {
    const pr = proposal.pullRequest;
    const detail = pr.detail;
    const title = {
      opened: `Opened draft PR #${pr.number}: ${detail?.title ?? proposal.summary}`,
      revised: `Pushed the revised fix to PR #${pr.number}: ${proposal.summary}`,
      retested: `Re-test passed; pushed the update to PR #${pr.number}`,
    }[how];
    const head = [`branch ${pr.branch}`, testsLine(proposal)];
    const diff = how === "retested" || detail === undefined ? [] : ["", ...detail.lines];
    this.log("github", title, {
      incidentId,
      detail: [...head, ...diff].join("\n"),
      code: diff.length > 0,
    });
  }

  private observeWorkshop(inner: Workshop): Workshop {
    const failed = (id: string, what: string, context: WorkContext) => (error: unknown) => {
      if (!context.signal.aborted) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log("agent", `${what} failed: ${reason}`, { incidentId: id });
      }
      throw error;
    };
    return {
      diagnose: async (input, context) => {
        const id = input.incident.incidentId;
        this.log("agent", `Claude started on ${id}: the stack trace and the repository`, {
          incidentId: id,
        });
        const onStep: WorkContext["onStep"] = (step) => {
          if (!context.signal.aborted && step.status !== "failed") {
            this.log("agent", `${step.status === "running" ? "Started" : "Done"}: ${step.label}`, {
              incidentId: id,
            });
          }
          context.onStep(step);
        };
        const diagnosed = await inner
          .diagnose(input, { ...context, onStep })
          .catch(failed(id, "Claude's diagnosis", context));
        if (context.signal.aborted) return diagnosed;
        this.log("agent", `Claude found the cause: ${diagnosed.rootCause}`, { incidentId: id });
        if (diagnosed.fix) this.logPullRequest(id, diagnosed.fix, "opened");
        if (diagnosed.suspectCommit) {
          const { sha, subject } = diagnosed.suspectCommit;
          this.log("agent", `Claude blames commit ${short(sha)} "${subject}"`, {
            incidentId: id,
            detail: "The server reverts it on a branch of its own as a second proposal.",
          });
        }
        return diagnosed;
      },
      revise: async (input, context) => {
        const id = input.incident.incidentId;
        this.log("agent", `Claude is revising the fix: "${input.instruction}"`, {
          incidentId: id,
        });
        const revised = await inner
          .revise(input, context)
          .catch(failed(id, "The revision", context));
        if (!context.signal.aborted) this.logPullRequest(id, revised, "revised");
        return revised;
      },
      prepare: async (input, context) => {
        const id = input.incident.incidentId;
        this.log(
          "server",
          input.proposal === "revert"
            ? `Reverting ${short(input.revertOf)} on a branch from main and running the suite (no model)`
            : `Preparing a rollback: reverting the merge ${short(input.revertOf)} and running the suite`,
          { incidentId: id },
        );
        const prepared = await inner
          .prepare(input, context)
          .catch(failed(id, `The ${input.proposal}`, context));
        if (!context.signal.aborted) this.logPullRequest(id, prepared, "opened");
        return prepared;
      },
      retest: async (input, context) => {
        const id = input.incident.incidentId;
        const number = input.proposal.pullRequest.number;
        this.log("server", `Main moved: re-testing PR #${number} on the new main`, {
          incidentId: id,
        });
        const retested = await inner
          .retest(input, context)
          .catch(failed(id, `The re-test of PR #${number}`, context));
        if (!context.signal.aborted) this.logPullRequest(id, retested, "retested");
        return retested;
      },
      release: (incidentId) => inner.release(incidentId),
      releaseAll: () => inner.releaseAll(),
    };
  }

  private observeSourceControl(inner: FakeSourceControl): SourceControl {
    return {
      mainHead: () => inner.mainHead(),
      mergedSha: (pullRequest) => inner.mergedSha(pullRequest),
      pullRequestHead: (pullRequest) => inner.pullRequestHead(pullRequest),
      mergePullRequest: async (pullRequest, note) => {
        try {
          const result = await inner.mergePullRequest(pullRequest, note);
          const merging = this.board.incidents.find(
            ({ stage }) =>
              stage.phase === "merging" &&
              acceptedProposal(stage).pullRequest.number === pullRequest.number,
          );
          this.log("github", `Squash-merged PR #${pullRequest.number} into main`, {
            incidentId: merging?.incidentId,
            detail: [
              `Commit message: ${note}`,
              ...(result.mergeSha ? [`Merge commit ${short(result.mergeSha)}`] : []),
            ].join("\n"),
          });
          return result;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          this.log("github", `The merge of PR #${pullRequest.number} was refused: ${reason}`);
          throw error;
        }
      },
      discardBranch: async (branch, note) => {
        const before = inner.closeCalls.length;
        // The fake closes synchronously, so the calls this one made are known before it settles.
        const done = inner.discardBranch(branch, note);
        const closed = inner.closeCalls.slice(before);
        await done;
        for (const { pullRequest } of closed) {
          this.log("github", `Closed PR #${pullRequest.number} and deleted ${branch}`, {
            incidentId: INCIDENT_ID.exec(note)?.[0],
            detail: note,
          });
        }
      },
    };
  }

  private observeChat(inner: ChatChannel): ChatChannel {
    return {
      post: async (message) => {
        const answer = await inner.post(message);
        const named = INCIDENT_ID.exec(message.text)?.[0];
        if (message.threadRef === undefined && named !== undefined) {
          this.threads.set(answer.threadRef, named);
        }
        const incidentId =
          named ??
          (message.threadRef === undefined ? undefined : this.threads.get(message.threadRef));
        const title =
          message.threadRef === undefined
            ? "Started the incident's Slack thread"
            : message.audience === "incidents+status"
              ? "Posted in the incident's Slack thread and the status channel"
              : "Posted in the incident's Slack thread";
        this.log("slack", title, { incidentId, detail: message.text });
        return answer;
      },
    };
  }

  private observeIncidentLog(inner: IncidentLog): IncidentLog {
    return {
      createIncident: async (incident) => {
        const answer = await inner.createIncident(incident);
        const id = incident.incidentId;
        this.log("notion", `Added ${id} to the Notion incident log`, { incidentId: id });
        return answer;
      },
      markNeedsHuman: async (incident, details) => {
        await inner.markNeedsHuman(incident, details);
        const id = incident.incidentId;
        this.log("notion", `Marked ${id} as needing a person in the incident log`, {
          incidentId: id,
        });
      },
      writePostMortem: async (incident, details) => {
        await inner.writePostMortem(incident, details);
        const id = incident.incidentId;
        this.log("notion", `Wrote the post-mortem for ${id} in Notion`, {
          incidentId: id,
          detail: readableBlocks(postMortemBlocks(incident, details)),
        });
      },
    };
  }

  private observeRunbooks(inner: Runbooks): Runbooks {
    return {
      search: async (query) => {
        const intake = this.intake;
        const matches = await inner.search(query);
        const [match] = matches;
        const incidentId = intake.incidentId;
        if (match === undefined) {
          this.log("notion", "No Notion runbook matched the alert", { incidentId });
        } else {
          this.log("notion", `Found the Notion runbook "${match.title}"`, {
            incidentId,
            detail: match.steps.map((step, index) => `${index + 1}. ${step}`).join("\n"),
          });
        }
        return matches;
      },
    };
  }

  private observeTranscriber(): Transcriber {
    return {
      transcribe: async (pcm, sampleRate) => {
        try {
          const words = await new FakeTranscriber(this.settings.transcript()).transcribe(
            pcm,
            sampleRate,
          );
          this.log("server", `Transcribed the recording: "${words}"`, {
            incidentId: this.listeningFor,
            detail:
              "The words go back to the lens; nothing reaches Claude until they are confirmed.",
          });
          return words;
        } catch (error) {
          this.log("server", "The transcription heard nothing", { incidentId: this.listeningFor });
          throw error;
        }
      },
    };
  }
}
