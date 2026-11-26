import type {
  Diagnosis,
  Incident,
  ProgressStep,
  PullRequest,
  PullRequestStatus,
} from "@oncall-hud/protocol";

export type AlertLevel = "fatal" | "error" | "warning" | "info" | "debug";

export interface StackFrame {
  /** As the SDK reported it, often an absolute path on the crashing host. */
  file: string;
  line: number;
  function: string;
  inApp: boolean;
}

export interface Alert {
  issueId: string;
  service: string;
  title: string;
  culprit: string;
  issueUrl: string;
  level: AlertLevel;
  /** When the event that raised the alert happened: the error's first sighting, or its return after a resolve. */
  firstSeenAt?: number;
  /** Frames of the crashing exception, innermost (the throwing frame) first. */
  stack?: StackFrame[];
}

export type OnProgress = (step: ProgressStep) => void;

export interface Fixer {
  diagnose(alert: Alert, onProgress: OnProgress): Promise<Diagnosis>;
  tweak(incident: Incident, instruction: string, onProgress: OnProgress): Promise<Diagnosis>;
  /** Frees what the fixer keeps for this incident, such as its checkout, once it has closed. */
  release(incident: Incident): Promise<void>;
  /** Frees everything, including work still running; called on shutdown. */
  releaseAll(): Promise<void>;
}

export interface SourceControl {
  /** Merges the PR only while its head is still `pullRequest.headSha`; otherwise throws
   * HeadMovedError and leaves it unmerged. */
  mergePullRequest(pullRequest: PullRequest): Promise<PullRequestStatus>;
  closePullRequest(pullRequest: Pick<PullRequest, "number">, note: string): Promise<void>;
}

export const HEAD_MOVED_NOTICE = "PR changed after tests ran. Review it again.";

/** The PR's branch gained a commit the agent did not test, so accept refused to merge it. */
export class HeadMovedError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string | undefined,
  ) {
    super(HEAD_MOVED_NOTICE);
    this.name = "HeadMovedError";
  }
}

/**
 * Who a message is for: the incident's thread, or the thread and the status channel too. An
 * adapter decides how; one whose two channels are the same may post once.
 */
export type ChatAudience = "incidents" | "incidents+status";

export interface ChatPost {
  audience: ChatAudience;
  text: string;
  /** The incident's thread, from the first post's answer; absent for the first post. */
  threadRef?: string;
}

export interface ChatChannel {
  post(message: ChatPost): Promise<{ threadRef: string }>;
}

export interface PostMortemDetails {
  mttrMs: number;
  firstSeenAt?: number;
}

export type NeedsHumanReason = "rejected" | "agent_failed";

export interface IncidentLog {
  createIncident(incident: Incident): Promise<{ pageId: string }>;
  markNeedsHuman(incident: Incident, details: { reason: NeedsHumanReason }): Promise<void>;
  writePostMortem(incident: Incident, details: PostMortemDetails): Promise<void>;
}

export interface RunbookMatch {
  title: string;
  notionPageId: string;
  steps: string[];
}

export interface Runbooks {
  search(query: string): Promise<RunbookMatch[]>;
}

export interface Metrics {
  errorRateSeries(alert: Alert): Promise<number[]>;
}

export interface Transcriber {
  /** The words in signed 16-bit little-endian mono PCM, or "" when there were none. */
  transcribe(pcm: Uint8Array, sampleRate: number): Promise<string>;
}

export interface Ports {
  fixer: Fixer;
  sourceControl: SourceControl;
  chat: ChatChannel[];
  incidentLog: IncidentLog;
  runbooks: Runbooks;
  metrics: Metrics;
  transcriber: Transcriber;
}
