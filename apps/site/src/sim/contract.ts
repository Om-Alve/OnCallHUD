/**
 * The contract between the in-browser simulation and the page. `src/sim` implements it; the demo
 * console and the sections only use what is declared here.
 *
 * The simulation runs the project's own code in the visitor's browser: the server's incident
 * service with its fake adapters (a scripted agent, a fake repository, fake Slack, Notion and
 * Sentry) and the plugin's reducer and screens. Nothing leaves the page.
 */
import type { Page } from "../../../plugin/src/page";

export type {
  Brightness,
  Container,
  Frame,
  ImageContainer,
  Page,
  TextContainer,
} from "../../../plugin/src/page";

/** What the R1 ring or the temple does. A hold is `hold_start`, then `hold_end` on release. */
export type RingInput =
  | "tap"
  | "double_tap"
  | "scroll_up"
  | "scroll_down"
  | "hold_start"
  | "hold_end";

/**
 * The plugin's screen ids, as `page.screen` carries them:
 * standby, inbox, queued, diagnosing, cockpit, regressed, voice, accept_confirm, reject_confirm,
 * keep_confirm, pr_detail, undo, merging, watching, resolved, escalated, rolled_back, failed.
 */
export type ScreenId = string;

/** A crash the visitor can trigger. */
export interface CrashOption {
  id: string;
  /** The service that crashes, such as "checkout-api". */
  service: string;
  /** A short name for the button, such as "Empty cart at checkout". */
  title: string;
  /** The error as Sentry titles it. */
  error: string;
  /** The request that crashes, such as "POST /checkout". */
  request: string;
  /** One plain sentence on what this crash shows, if anything beyond the others. */
  note?: string;
}

export type ActivitySource =
  | "app"
  | "sentry"
  | "server"
  | "agent"
  | "github"
  | "slack"
  | "notion"
  | "glasses";

/** One thing that happened off the lens: an alert, an agent step, a PR, a Slack post, a merge. */
export interface ActivityEvent {
  id: number;
  /** Milliseconds since the epoch. */
  at: number;
  source: ActivitySource;
  incidentId?: string;
  /** One line of plain text. */
  title: string;
  /** An optional body of plain text, which may have several lines. */
  detail?: string;
  /** The body is code or a diff, to be set in the monospace face. */
  code?: boolean;
}

export interface IncidentSummary {
  /** Such as "INC-212". */
  incidentId: string;
  service: string;
  /** The protocol's phase: queued, diagnosing, ready, undo_window, merging, watching, regressed,
   * resolved, escalated or failed. */
  phase: string;
  /** The first issue's title. */
  title: string;
  openedAt: number;
  open: boolean;
}

export interface DemoSnapshot {
  /** Exactly what the plugin's `render` returned: what the lens shows now. */
  page: Page;
  screen: ScreenId;
  connection: "connecting" | "online" | "offline";
  /** Open incidents first, in inbox order, then the recently closed ones. */
  incidents: IncidentSummary[];
  /** Oldest first. */
  activity: ActivityEvent[];
  /** The voice screen is recording. */
  micOpen: boolean;
  /** An incident is being watched after a merge, so `errorsAfterMerge` would do something. */
  canRegress: boolean;
}

/**
 * Added: the timings `createDemo(options?)` takes, each optional. The defaults make a good demo:
 * a fake agent step of 1400 ms, a watch of 10 s after the merge with a 3 s grace period, and 2
 * agents at once.
 */
export interface DemoOptions {
  /** How long each step of the scripted agent, and each mechanical job, takes. */
  stepMs?: number;
  /** How long the server watches the errors after a merge, and the grace period at its start. */
  watch?: { ms: number; graceMs: number };
  /** How many incidents are diagnosed at once; further ones wait in the queue. */
  maxAgents?: number;
}

export interface Demo {
  /** For React's useSyncExternalStore: the snapshot is the same object until something changes. */
  subscribe(listener: () => void): () => void;
  getSnapshot(): DemoSnapshot;

  /** The crashes on offer, in the order to show them. */
  readonly crashes: readonly CrashOption[];
  /** Crashes the demo app. Triggering one that is already open counts as one more event of it. */
  crash(id: string): void;
  /** The errors of a watched incident keep coming after its merge, so the fix did not hold. */
  errorsAfterMerge(): void;

  /** One input from the ring. */
  input(event: RingInput): void;
  /** What the microphone hears on the next voice hold. */
  setTranscript(text: string): void;
  /** The sentence it hears unless `setTranscript` says otherwise. */
  readonly defaultTranscript: string;

  /** Cuts or restores the connection between the glasses and the server. */
  setOnline(online: boolean): void;
  /** Back to a clean standby: no incidents, no activity, online. */
  reset(): void;
  /**
   * Stops every timer and drops the run. The demo starts on the first `subscribe` or action, and
   * after a dispose the next one starts it afresh (React StrictMode disposes and resubscribes).
   */
  dispose(): void;
}
