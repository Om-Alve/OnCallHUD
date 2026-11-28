import type {
  EscalationReason,
  Incident,
  IncidentIn,
  PullRequest,
  PullRequestStatus,
} from "@oncall-hud/protocol";
import type { Workshop } from "./workshop";

export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface MergeResult {
  status: Extract<PullRequestStatus, "MERGED" | "APPROVED">;
  /**
   * The commit main points at after the merge; absent when ACCEPT_MODE=ready only marked the PR
   * ready for review, and a person still has to merge it on GitHub.
   */
  mergeSha?: string;
}

/** One repository the fixes go to: its main branch and its pull requests. */
export interface SourceControl {
  /** The commit main points at now. */
  mainHead(): Promise<string>;
  /** The merge commit when the PR is already merged, else undefined. */
  mergedSha(pullRequest: Pick<PullRequest, "number">): Promise<string | undefined>;
  /** Merges the PR only while its head is still `pullRequest.headSha`; otherwise throws
   * HeadMovedError and leaves it unmerged. `note` is the merge commit's message. */
  mergePullRequest(pullRequest: PullRequest, note: string): Promise<MergeResult>;
  /** The commit the PR's branch points at now, and whether the PR is still open. */
  pullRequestHead(
    pullRequest: Pick<PullRequest, "number">,
  ): Promise<{ headSha: string; open: boolean }>;
  /**
   * Closes every open PR from `branch` with `note` and deletes the branch. A branch that is
   * already gone is not an error, so the same call can be repeated after an interruption.
   */
  discardBranch(branch: string, note: string): Promise<void>;
}

const HEAD_MOVED_NOTICE = "PR changed after tests ran. Review it again.";
/** The PR's head is a later commit the workshop tested and pushed, whose result was lost. */
export const RECOVERED_NOTICE = "PR got a tested update. Review it again.";

/** The PR's branch gained a commit that was not tested, so accept refused to merge it. */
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
type ChatAudience = "incidents" | "incidents+status";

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
  /** The agent's one-line cause, which the resolved stage no longer carries. */
  rootCause?: string;
  /** How long the server watched the error rate after the merge. */
  watchMs: number;
}

export type NeedsHumanReason = EscalationReason | "agent_failed";

export interface IncidentLog {
  createIncident(incident: Incident): Promise<{ pageId: string }>;
  markNeedsHuman(
    incident: Incident,
    details: { reason: NeedsHumanReason; rootCause?: string },
  ): Promise<void>;
  writePostMortem(incident: IncidentIn<"resolved">, details: PostMortemDetails): Promise<void>;
}

export interface RunbookMatch {
  title: string;
  notionPageId: string;
  steps: string[];
  /** What the service is and how it works, when the runbook says. */
  about?: string;
}

export interface Runbooks {
  search(query: string): Promise<RunbookMatch[]>;
}

export interface Metrics {
  /** Errors per minute across these issues, one value a minute, newest last. */
  errorRateSeries(issueIds: string[]): Promise<number[]>;
  /** Error events of these issues at or after `sinceMs`. */
  eventsSince(issueIds: string[], sinceMs: number): Promise<number>;
}

export interface Transcriber {
  /** The words in signed 16-bit little-endian mono PCM, or "" when there were none. */
  transcribe(pcm: Uint8Array, sampleRate: number): Promise<string>;
}

export interface Ports {
  /** Sends each call to the workshop of the incident's repository. */
  workshop: Workshop;
  /** The source control of one of the server's repositories, by owner/name. */
  sourceControlOf: (repository: string) => SourceControl;
  chat: ChatChannel[];
  incidentLog: IncidentLog;
  runbooks: Runbooks;
  metrics: Metrics;
  transcriber: Transcriber;
}
