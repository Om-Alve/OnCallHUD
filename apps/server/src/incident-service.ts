import {
  type ClientMessage,
  type Incident,
  type IncidentEvent,
  type IncidentIn,
  type Phase,
  type ServerMessage,
  transition,
} from "@oncall-hud/protocol";
import {
  escalatedText,
  failedText,
  type Handles,
  readyText,
  rejectionNote,
  resolvedText,
  triageText,
  tweakedText,
} from "./chat-text";
import {
  type Alert,
  type ChatAudience,
  HeadMovedError,
  type NeedsHumanReason,
  type Ports,
} from "./ports";
import { NOT_ACTIVE, refusal } from "./refusals";
import type { StateStore } from "./state";

export type Command = Exclude<ClientMessage, { type: "SYNC" | "VOICE_TWEAK" }>;
export type VoiceTweak = Extract<ClientMessage, { type: "VOICE_TWEAK" }>;
export type CommandResult = { ok: true } | { ok: false; code: string; message: string };
export type OpenResult = { incidentId: string } | { duplicate: true };
export type Logger = (message: string, error?: unknown) => void;
type RecentIncident = Extract<ServerMessage, { type: "STANDBY" }>["recent"][number];

export interface IncidentServiceOptions {
  ports: Ports;
  services: string[];
  handles: Handles;
  now: () => number;
  /** Holds the next incident number across restarts. */
  state: StateStore;
  setTimer: (fn: () => void, ms: number) => () => void;
  log: Logger;
}

interface Active {
  incident: Incident;
  alert: Alert;
  readyPinged: boolean;
  // One thread reference per chat channel, undefined where the first post failed.
  threads: Promise<(string | undefined)[]>;
  cancelUndoTimer?: () => void;
  cancelSeriesTimer?: () => void;
}

type Effect<P extends Phase> = (incident: IncidentIn<P>, active: Active) => void;

export const NOT_UNDERSTOOD = "Didn't catch that. Hold and speak again.";

/** A transcript worth sending to the fixer: at least two words once punctuation is gone. */
function isInstruction(transcript: string): boolean {
  const words = transcript
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return words.length >= 2;
}
const RECENT_LIMIT = 10;
// Sentry ingests with a delay, so the newest minute fills in after the alert arrives.
export const SERIES_REFRESH_MS = 20_000;

function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n")[0]?.trim() || "unknown error";
}

function toEvent(command: Command, at: number): IncidentEvent {
  switch (command.type) {
    case "ACCEPT_FIX":
      return { type: "accept", at };
    case "UNDO_ACCEPT":
      return { type: "undo" };
    case "REJECT_FIX":
      return { type: "reject", at };
    case "TWEAK_TEXT":
      return { type: "tweak_requested", instruction: command.instruction, via: "text" };
    case "RUNBOOK_STEP_CHECK":
      return {
        type: "runbook_step_checked",
        stepIndex: command.stepIndex,
        checked: command.checked,
      };
  }
}

function closedAt(incident: Incident, now: number): number {
  if (incident.phase === "resolved") return incident.resolvedAt;
  if (incident.phase === "escalated") return incident.escalatedAt;
  return now;
}

export class IncidentService {
  private active: Active | null = null;
  private recent: RecentIncident[] = [];
  private readonly subscribers = new Set<(message: ServerMessage) => void>();

  constructor(private readonly options: IncidentServiceOptions) {}

  snapshot(): ServerMessage {
    if (this.active) return this.update(this.active.incident);
    return {
      type: "STANDBY",
      serverTime: this.options.now(),
      services: this.options.services,
      recent: this.recent,
    };
  }

  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  openFromAlert(alert: Alert): OpenResult {
    if (this.active) {
      this.options.log(
        `Duplicate alert ${alert.issueId} ignored while ${this.active.incident.incidentId} is active`,
      );
      return { duplicate: true };
    }
    const number = this.options.state.load().nextIncidentNumber;
    this.options.state.save({ ...this.options.state.load(), nextIncidentNumber: number + 1 });
    const incident: Incident = {
      incidentId: `INC-${number}`,
      service: alert.service,
      severity: alert.level === "fatal" || alert.level === "error" ? "P1" : "P2",
      sentryIssueUrl: alert.issueUrl,
      errorRateSeries: [],
      openedAt: this.options.now(),
      phase: "triaging",
      steps: [],
    };
    const active: Active = {
      incident,
      alert,
      readyPinged: false,
      threads: Promise.resolve([]),
    };
    this.active = active;
    this.enter(active);
    return { incidentId: incident.incidentId };
  }

  command(command: Command): CommandResult {
    const active = this.active;
    if (!active || active.incident.incidentId !== command.incidentId) {
      return {
        ok: false,
        code: "unknown_incident",
        message: NOT_ACTIVE,
      };
    }
    const phase = active.incident.phase;
    if (!this.dispatch(active, toEvent(command, this.options.now()))) {
      return { ok: false, code: "illegal_command", message: refusal(command.type, phase) };
    }
    return { ok: true };
  }

  /** Transcribes a spoken tweak and starts it if the incident is still ready when the words arrive. */
  async voiceTweak(command: VoiceTweak): Promise<CommandResult> {
    const active = this.active;
    if (!active || active.incident.incidentId !== command.incidentId) {
      return {
        ok: false,
        code: "unknown_incident",
        message: NOT_ACTIVE,
      };
    }
    if (active.incident.phase !== "ready") {
      return {
        ok: false,
        code: "illegal_command",
        message: refusal("VOICE_TWEAK", active.incident.phase),
      };
    }
    const pcm = Buffer.from(command.pcmBase64, "base64");
    let transcript: string;
    try {
      transcript = (
        await this.options.ports.transcriber.transcribe(pcm, command.sampleRate)
      ).trim();
    } catch (error) {
      this.options.log(`Transcription failed for ${command.incidentId}`, error);
      return { ok: false, code: "not_understood", message: NOT_UNDERSTOOD };
    }
    if (!isInstruction(transcript)) {
      this.options.log(`Voice tweak for ${command.incidentId} heard ${JSON.stringify(transcript)}`);
      return { ok: false, code: "not_understood", message: NOT_UNDERSTOOD };
    }
    if (this.active !== active || active.incident.phase !== "ready") {
      return {
        ok: false,
        code: "illegal_command",
        message: refusal("VOICE_TWEAK", active.incident.phase),
      };
    }
    this.dispatch(active, { type: "tweak_requested", instruction: transcript, via: "voice" });
    return { ok: true };
  }

  private dispatch(active: Active, event: IncidentEvent): boolean {
    if (this.active !== active) return false;
    const result = transition(active.incident, event);
    if (!result.ok) return false;
    const previous = active.incident.phase;
    active.incident = result.incident;
    if (result.incident.phase === previous) {
      this.broadcast(this.update(result.incident));
      return true;
    }
    if (previous === "undo_window") {
      active.cancelUndoTimer?.();
      active.cancelUndoTimer = undefined;
    }
    this.enter(active);
    return true;
  }

  private enter(active: Active): void {
    const incident = active.incident;
    this.broadcast(this.update(incident));
    if (
      incident.phase === "resolved" ||
      incident.phase === "escalated" ||
      incident.phase === "failed"
    ) {
      this.active = null;
      active.cancelSeriesTimer?.();
      active.cancelSeriesTimer = undefined;
      this.options.ports.fixer
        .release(incident)
        .catch((error) =>
          this.options.log(
            `Releasing the fixer's workspace failed for ${incident.incidentId}`,
            error,
          ),
        );
      this.recent = [
        {
          incidentId: incident.incidentId,
          service: incident.service,
          outcome: incident.phase,
          closedAt: closedAt(incident, this.options.now()),
        },
        ...this.recent,
      ].slice(0, RECENT_LIMIT);
    }
    // TypeScript cannot correlate the phase with its effect through the index, so the lookup is widened.
    const effect = this.effects[incident.phase] as Effect<Phase> | undefined;
    effect?.(incident, active);
  }

  private readonly effects: { [P in Phase]?: Effect<P> } = {
    triaging: (incident, active) => {
      const { chat, incidentLog, fixer } = this.options.ports;
      const text = triageText(incident, active.alert);
      active.threads = Promise.all(
        chat.map((channel) =>
          channel.post({ audience: "incidents", text }).then(
            ({ threadRef }) => threadRef,
            (error) => {
              this.options.log(`Chat triage post failed for ${incident.incidentId}`, error);
              return undefined;
            },
          ),
        ),
      );
      incidentLog.createIncident(incident).then(
        ({ pageId }) => this.dispatch(active, { type: "annotated", notionIncidentPageId: pageId }),
        (error) => this.options.log(`Incident log row failed for ${incident.incidentId}`, error),
      );
      this.refreshSeries(active);
      fixer
        .diagnose(active.alert, (step) => this.dispatch(active, { type: "progress", step }))
        .then(
          (diagnosis) => this.dispatch(active, { type: "diagnosed", diagnosis }),
          (error) => this.dispatch(active, { type: "agent_failed", reason: oneLine(error) }),
        );
    },
    ready: (incident, active) => {
      if (active.readyPinged) return;
      active.readyPinged = true;
      this.postToChat(
        active,
        "incidents",
        readyText(incident, incident.diagnosis, this.options.handles),
      );
    },
    tweaking: (incident, active) => {
      this.options.ports.fixer
        .tweak(incident, incident.instruction, () => {})
        .then(
          (diagnosis) => {
            const applied = { type: "tweak_applied", diagnosis, at: this.options.now() } as const;
            if (!this.dispatch(active, applied)) return;
            const text = tweakedText(incident.instruction, diagnosis, this.options.handles);
            this.postToChat(active, "incidents", text);
          },
          (error) =>
            this.dispatch(active, {
              type: "tweak_failed",
              reason: `Tweak failed: ${oneLine(error)}`,
            }),
        );
    },
    undo_window: (incident, active) => {
      active.cancelUndoTimer = this.options.setTimer(
        () => this.dispatch(active, { type: "undo_window_elapsed" }),
        Math.max(0, incident.undoDeadline - this.options.now()),
      );
    },
    executing: (incident, active) => {
      this.options.ports.sourceControl.mergePullRequest(incident.diagnosis.pullRequest).then(
        (pullRequestStatus) =>
          this.dispatch(active, { type: "executed", at: this.options.now(), pullRequestStatus }),
        (error) => {
          if (error instanceof HeadMovedError) {
            this.options.log(
              `Merge refused for ${incident.incidentId}: head ${error.actual ?? "unknown"} is not the tested ${error.expected}`,
            );
          }
          this.dispatch(active, {
            type: "execute_failed",
            reason:
              error instanceof HeadMovedError ? error.message : `Merge failed: ${oneLine(error)}`,
          });
        },
      );
    },
    resolved: (incident, active) => {
      const text = resolvedText(incident.diagnosis, this.options.handles);
      this.postToChat(active, "incidents+status", text);
      this.options.ports.incidentLog
        .writePostMortem(incident, {
          mttrMs: incident.resolvedAt - incident.openedAt,
          ...(active.alert.firstSeenAt === undefined
            ? {}
            : { firstSeenAt: active.alert.firstSeenAt }),
        })
        .catch((error) => this.options.log(`Post-mortem failed for ${incident.incidentId}`, error));
    },
    escalated: (incident, active) => {
      this.options.ports.sourceControl
        .closePullRequest(incident.diagnosis.pullRequest, rejectionNote(incident))
        .catch((error) =>
          this.options.log(`Closing the PR failed for ${incident.incidentId}`, error),
        );
      this.postToChat(active, "incidents", escalatedText(incident.diagnosis, this.options.handles));
      this.markNeedsHuman(incident, "rejected");
    },
    failed: (incident, active) => {
      this.postToChat(active, "incidents", failedText(incident, this.options.handles));
      this.markNeedsHuman(incident, "agent_failed");
    },
  };

  private refreshSeries(active: Active): void {
    const incidentId = active.incident.incidentId;
    this.options.ports.metrics
      .errorRateSeries(active.alert)
      .then(
        (errorRateSeries) => {
          if (errorRateSeries.join() !== active.incident.errorRateSeries.join()) {
            this.dispatch(active, { type: "annotated", errorRateSeries });
          }
        },
        (error) => this.options.log(`Error series failed for ${incidentId}`, error),
      )
      .finally(() => {
        if (this.active !== active) return;
        active.cancelSeriesTimer = this.options.setTimer(
          () => this.refreshSeries(active),
          SERIES_REFRESH_MS,
        );
      });
  }

  private markNeedsHuman(incident: Incident, reason: NeedsHumanReason): void {
    this.options.ports.incidentLog
      .markNeedsHuman(incident, { reason })
      .catch((error) =>
        this.options.log(`Marking needs-human failed for ${incident.incidentId}`, error),
      );
  }

  private postToChat(active: Active, audience: ChatAudience, text: string): void {
    const incidentId = active.incident.incidentId;
    void active.threads.then((threads) =>
      Promise.all(
        this.options.ports.chat.map((chat, index) => {
          const threadRef = threads[index];
          return chat
            .post(threadRef === undefined ? { audience, text } : { audience, text, threadRef })
            .catch((error) => this.options.log(`Chat post failed for ${incidentId}`, error));
        }),
      ),
    );
  }

  private update(incident: Incident): ServerMessage {
    return { type: "INCIDENT_UPDATE", serverTime: this.options.now(), incident };
  }

  private broadcast(message: ServerMessage): void {
    for (const listener of this.subscribers) listener(message);
  }
}
