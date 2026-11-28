import { type AlertFacts, AlertLevelSchema, type StackFrame } from "@oncall-hud/protocol";
import { z } from "zod";
import type { Logger } from "./incident-service";
import type { SentryApi } from "./sentry-api";

/** Hands alerts to the incident service by itself, beside the Sentry webhook. */
export interface AlertSource {
  /** Starts handing alerts to `open`, the same intake the webhook uses; returns a stop function. */
  start(open: (alert: AlertFacts) => unknown): () => void;
}

/** Hands over no alerts; the webhook alone opens incidents. */
export class FakeAlertSource implements AlertSource {
  start(_open: (alert: AlertFacts) => unknown): () => void {
    return () => {};
  }
}

/** Several sources as one: they start and stop together. */
export function alertSources(sources: AlertSource[]): AlertSource {
  return {
    start: (open) => {
      const stops = sources.map((source) => source.start(open));
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

export const DEFAULT_POLL_INTERVAL_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
// Sorted by last seen, so a new or regressed issue is on the first page.
const PAGE_SIZE = 100;
// What Sentry calls an unresolved issue that the alert's two triggers fire on: its first
// event, or its first event after a resolve. "ongoing" and "escalating" never open one.
const FRESH = new Set(["new", "regressed"]);

const LevelSchema = AlertLevelSchema.catch("error");

const IssueSchema = z.object({
  id: z.string().min(1),
  substatus: z.string().nullish(),
  level: LevelSchema,
  firstSeen: z.iso.datetime({ offset: true }),
  permalink: z.string().min(1),
  project: z.object({ slug: z.string().min(1) }),
});
type Issue = z.infer<typeof IssueSchema>;

const FrameSchema = z.object({
  filename: z.string().nullish(),
  absPath: z.string().nullish(),
  function: z.string().nullish(),
  lineNo: z.number().int().nullish(),
  inApp: z.boolean().nullish(),
});

const ExceptionDataSchema = z.object({
  values: z.array(z.object({ stacktrace: z.object({ frames: z.array(FrameSchema) }).nullish() })),
});

const EventSchema = z.object({
  title: z.string().min(1),
  culprit: z.string().nullish(),
  dateCreated: z.iso.datetime({ offset: true }).nullish().catch(undefined),
  entries: z.array(z.object({ type: z.string(), data: z.unknown() })),
  // The webhook's event.environment and event.release; the API has them only as tags.
  tags: z
    .array(z.object({ key: z.string(), value: z.string().nullish() }))
    .nullish()
    .catch(undefined),
});

function tag(event: z.infer<typeof EventSchema>, key: string): string | undefined {
  return event.tags?.find((entry) => entry.key === key)?.value || undefined;
}

// The API names frames in camelCase where the webhook uses snake_case; the result is the same.
function toStack(entries: z.infer<typeof EventSchema>["entries"]): StackFrame[] {
  const exception = ExceptionDataSchema.safeParse(
    entries.find((entry) => entry.type === "exception")?.data,
  );
  const frames = exception.success ? (exception.data.values.at(-1)?.stacktrace?.frames ?? []) : [];
  return frames
    .flatMap((frame) => {
      const file = frame.filename ?? frame.absPath;
      if (!file || frame.lineNo == null) return [];
      return [
        {
          file,
          line: frame.lineNo,
          function: frame.function ?? "<anonymous>",
          inApp: frame.inApp === true,
        },
      ];
    })
    .reverse();
}

/** The Alert the webhook would have produced for this issue and its latest event. */
export function alertFromIssue(issue: Issue, latestEvent: unknown): AlertFacts {
  const event = EventSchema.parse(latestEvent);
  const stack = toStack(event.entries);
  const environment = tag(event, "environment");
  const release = tag(event, "release");
  // A new issue began with its first event; a regression with an event the list does not name,
  // and the latest one is at most a poll interval and Sentry's ingestion later.
  const firstSeenAt =
    issue.substatus === "new"
      ? Date.parse(issue.firstSeen)
      : event.dateCreated
        ? Date.parse(event.dateCreated)
        : undefined;
  return {
    issueId: issue.id,
    service: issue.project.slug,
    title: event.title,
    culprit: event.culprit ?? "",
    issueUrl: issue.permalink,
    level: issue.level,
    ...(environment === undefined ? {} : { environment }),
    ...(release === undefined ? {} : { release }),
    ...(firstSeenAt === undefined ? {} : { firstSeenAt }),
    ...(stack.length > 0 ? { stack } : {}),
  };
}

export interface SentryIssuePollerOptions {
  api: SentryApi;
  /** The slug of the project whose issues it lists. */
  project: string;
  intervalMs: number;
  log: Logger;
  now?: () => number;
}

/**
 * Lists the project's unresolved issues every interval and hands each issue that became new or
 * regressed since the last poll to the incident service's intake, as the webhook does.
 *
 * The first poll after start opens only issues first seen after the start: an issue already
 * unresolved before it may have had its incident in the previous process, and the webhook
 * covers a regression in the moment before the first poll. An issue is forgotten when it
 * leaves the unresolved list, so after a resolve (demo:reset) its next event opens it again.
 */
export class SentryIssuePoller implements AlertSource {
  private readonly now: () => number;
  private known?: Set<string>;
  private failures = 0;
  private lastFailure?: string;

  constructor(private readonly options: SentryIssuePollerOptions) {
    this.now = options.now ?? Date.now;
  }

  start(open: (alert: AlertFacts) => unknown): () => void {
    const startedAt = this.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Each delay counts from the start of the poll before it, so a slow answer (about 0.5 s
    // from sentry.io) does not stretch the interval; polls never overlap.
    const loop = async () => {
      const began = this.now();
      const delay = await this.poll(open, startedAt);
      if (!stopped) timer = setTimeout(loop, Math.max(0, began + delay - this.now()));
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  private listPath(): string {
    const { org } = this.options.api.options;
    const query = new URLSearchParams({
      query: `is:unresolved project:${this.options.project}`,
      statsPeriod: "14d",
      groupStatsPeriod: "",
      sort: "date",
      limit: String(PAGE_SIZE),
      shortIdLookup: "0",
    });
    return `organizations/${org}/issues/?${query}`;
  }

  private async latestEvent(issueId: string): Promise<unknown> {
    const { org } = this.options.api.options;
    return this.options.api.get(`organizations/${org}/issues/${issueId}/events/latest/`);
  }

  /** One poll; never throws. Returns the delay before the next one. */
  private async poll(open: (alert: AlertFacts) => unknown, startedAt: number): Promise<number> {
    let issues: Issue[];
    try {
      issues = z.array(IssueSchema).parse(await this.options.api.get(this.listPath()));
    } catch (error) {
      return this.failed(error);
    }
    const baseline = this.known === undefined;
    const known = this.known ?? new Set<string>();
    // A full page may have pushed a known issue off the end, which is not a resolve.
    const next = new Set(issues.length < PAGE_SIZE ? [] : known);
    let failure: unknown;
    for (const issue of issues) {
      next.add(issue.id);
      if (known.has(issue.id) || !FRESH.has(issue.substatus ?? "")) continue;
      if (baseline && Date.parse(issue.firstSeen) < startedAt) continue;
      let alert: AlertFacts;
      try {
        alert = alertFromIssue(issue, await this.latestEvent(issue.id));
      } catch (error) {
        // Not yet seen: the next poll tries this issue again.
        next.delete(issue.id);
        failure = error;
        continue;
      }
      this.options.log(`sentry poll: issue ${issue.id} is ${issue.substatus}; opening an incident`);
      try {
        open(alert);
      } catch (error) {
        this.options.log(`sentry poll: opening an incident for ${issue.id} failed`, error);
      }
    }
    this.known = next;
    if (failure !== undefined) return this.failed(failure);
    if (this.failures > 0) {
      this.options.log(`sentry poll: working again after ${this.failures} failed polls`);
      this.failures = 0;
      this.lastFailure = undefined;
    }
    return this.options.intervalMs;
  }

  // Doubles the delay per failure in a row; logs only when the reason changes.
  private failed(error: unknown): number {
    this.failures += 1;
    const delay = Math.min(this.options.intervalMs * 2 ** this.failures, MAX_BACKOFF_MS);
    const reason = error instanceof Error ? error.message : String(error);
    if (reason !== this.lastFailure) {
      this.lastFailure = reason;
      this.options.log(
        `sentry poll: ${reason.split("\n")[0]}; retrying with backoff up to ${MAX_BACKOFF_MS / 1000} s`,
      );
    }
    return delay;
  }
}
