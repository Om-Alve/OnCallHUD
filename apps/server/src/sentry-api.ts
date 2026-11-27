import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import type { SentryAuth, SentryInstallationAuth } from "./config";
import type { HttpFetch } from "./github";
import type { Metrics } from "./ports";

export interface SentryApiOptions {
  auth: SentryAuth;
  org: string;
  project: string;
  fetch?: HttpFetch;
  apiUrl?: string;
  now?: () => number;
}

export const SERIES_MINUTES = 15;
const MINUTE_MS = 60_000;

/** A Sentry failure with a one-line message a person can act on. */
export class SentryApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SentryApiError";
  }
}

// events-stats answers [[unixSeconds, [{ count }]], ...], one entry per interval.
const EventsStatsSchema = z.object({
  data: z.array(z.tuple([z.number(), z.array(z.object({ count: z.number() }))])),
});

// The Discover events endpoint with field=count() answers one row: { data: [{ "count()": n }] }.
const EventsCountSchema = z.object({ data: z.array(z.object({ "count()": z.number() })) });

const IssueListSchema = z.array(z.object({ id: z.string() }));

const MintedTokenSchema = z.object({ token: z.string().min(1), expiresAt: z.string() });
// A minted token lives 8 hours; one this close to its end is replaced before use.
const TOKEN_MARGIN_MS = 60_000;

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A client-secret JWT, which Sentry accepts in exchange for a new token of the installation. */
export function clientSecretJwt(clientId: string, clientSecret: string, nowMs: number): string {
  const issuedAt = Math.floor(nowMs / 1000);
  const unsigned = `${base64Url({ alg: "HS256", typ: "JWT" })}.${base64Url({
    iss: clientId,
    sub: clientId,
    iat: issuedAt,
    exp: issuedAt + 60,
    jti: randomUUID(),
  })}`;
  const signature = createHmac("sha256", clientSecret).update(unsigned).digest("base64url");
  return `${unsigned}.${signature}`;
}

/** Errors per minute from an events-stats response, one slot per minute from startMs. */
export function toPerMinuteSeries(response: unknown, startMs: number): number[] {
  const { data } = EventsStatsSchema.parse(response);
  const series: number[] = new Array(SERIES_MINUTES).fill(0);
  for (const [seconds, values] of data) {
    const slot = Math.floor((seconds * 1000 - startMs) / MINUTE_MS);
    if (slot < 0 || slot >= SERIES_MINUTES) continue;
    series[slot] = (series[slot] ?? 0) + values.reduce((sum, value) => sum + value.count, 0);
  }
  return series;
}

function failure(method: string, path: string, status: number, text: string): SentryApiError {
  const detail = text.replace(/\s+/g, " ").trim().slice(0, 200);
  return new SentryApiError(
    `Sentry ${method} ${path.split("?")[0]} answered ${status}${detail ? `: ${detail}` : ""}`,
    status,
  );
}

interface MintedToken {
  token: string;
  expiresAtMs: number;
}

export class SentryApi {
  private readonly fetch: HttpFetch;
  private readonly apiUrl: string;
  private readonly now: () => number;
  private cached?: MintedToken;
  // Each mint revokes the installation's previous token, so concurrent callers share one mint.
  private minting?: Promise<MintedToken>;

  constructor(readonly options: SentryApiOptions) {
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.apiUrl = options.apiUrl ?? "https://sentry.io";
    this.now = options.now ?? Date.now;
  }

  private async mintToken(auth: SentryInstallationAuth): Promise<MintedToken> {
    const path = `sentry-app-installations/${auth.installationId}/authorizations/`;
    const response = await this.fetch(`${this.apiUrl}/api/0/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientSecretJwt(auth.clientId, auth.clientSecret, this.now())}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grant_type: "urn:sentry:params:oauth:grant-type:jwt-bearer",
        client_id: auth.clientId,
      }),
    });
    const text = await response.text();
    if (!response.ok) throw failure("POST", path, response.status, text);
    const { token, expiresAt } = MintedTokenSchema.parse(JSON.parse(text));
    return { token, expiresAtMs: Date.parse(expiresAt) };
  }

  private async token(): Promise<string> {
    const auth = this.options.auth;
    if ("token" in auth) return auth.token;
    if (this.cached && this.cached.expiresAtMs - this.now() > TOKEN_MARGIN_MS) {
      return this.cached.token;
    }
    this.minting ??= this.mintToken(auth)
      .then((minted) => {
        this.cached = minted;
        return minted;
      })
      .finally(() => {
        this.minting = undefined;
      });
    return (await this.minting).token;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const send = async (token: string) =>
      this.fetch(`${this.apiUrl}/api/0/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const token = await this.token();
    let response = await send(token);
    // Another process minting for the same installation (demo:reset, a second server) revokes ours.
    if (response.status === 401 && "installationId" in this.options.auth) {
      await response.body?.cancel();
      if (this.cached?.token === token) this.cached = undefined;
      response = await send(await this.token());
    }
    const text = await response.text();
    if (!response.ok) throw failure(method, path, response.status, text);
    return text ? JSON.parse(text) : undefined;
  }

  /** A GET on the API, path relative to /api/0/; the answer is the parsed JSON. */
  get(path: string): Promise<unknown> {
    return this.request("GET", path);
  }

  /** Error events of these issues per minute over the 15 minutes ending with the current minute. */
  async issuesErrorsPerMinute(issueIds: string[], nowMs: number): Promise<number[]> {
    const endMs = (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS;
    const startMs = endMs - SERIES_MINUTES * MINUTE_MS;
    const body = await this.eventsStats(issueIds, startMs, endMs);
    return toPerMinuteSeries(body, startMs);
  }

  /**
   * Error events of these issues from `sinceMs` to now, counted by Discover with the exact times
   * as bounds. events-stats would bucket them by the minute, and an event in the minute holding
   * `sinceMs` could not be told from one before it.
   */
  async issuesEventsSince(issueIds: string[], sinceMs: number, nowMs: number): Promise<number> {
    if (sinceMs >= nowMs) return 0;
    const query = new URLSearchParams({
      dataset: "errors",
      field: "count()",
      query: `issue.id:[${issueIds.join(",")}]`,
      start: new Date(sinceMs).toISOString(),
      end: new Date(nowMs).toISOString(),
    });
    const body = await this.request("GET", `organizations/${this.options.org}/events/?${query}`);
    return EventsCountSchema.parse(body).data.reduce((sum, row) => sum + row["count()"], 0);
  }

  private eventsStats(issueIds: string[], startMs: number, endMs: number): Promise<unknown> {
    const query = new URLSearchParams({
      dataset: "errors",
      yAxis: "count()",
      interval: "1m",
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      query: `issue.id:[${issueIds.join(",")}]`,
    });
    return this.request("GET", `organizations/${this.options.org}/events-stats/?${query}`);
  }

  async unresolvedIssueIds(): Promise<string[]> {
    const { org, project } = this.options;
    const body = await this.request(
      "GET",
      `projects/${org}/${project}/issues/?query=is%3Aunresolved&statsPeriod=&limit=100`,
    );
    return IssueListSchema.parse(body).map((issue) => issue.id);
  }

  private issuesPath(ids: string[]): string {
    const query = new URLSearchParams(ids.map((id): [string, string] => ["id", id]));
    return `projects/${this.options.org}/${this.options.project}/issues/?${query}`;
  }

  async resolveIssues(ids: string[]): Promise<void> {
    await this.request("PUT", this.issuesPath(ids), { status: "resolved" });
  }
}

export class SentryMetrics implements Metrics {
  constructor(
    private readonly api: SentryApi,
    private readonly now: () => number = Date.now,
  ) {}

  errorRateSeries(issueIds: string[]): Promise<number[]> {
    return this.api.issuesErrorsPerMinute(issueIds, this.now());
  }

  eventsSince(issueIds: string[], sinceMs: number): Promise<number> {
    return this.api.issuesEventsSince(issueIds, sinceMs, this.now());
  }
}

export type ResetOutcome = { action: "none" } | { action: "resolved"; issueIds: string[] };

/**
 * Resolves the project's open issues, so the next crash regresses one and its alert fires.
 * Deleting them instead races Sentry's asynchronous deletion: a crash soon after is grouped into
 * the issue being deleted and vanishes with it, alert and all.
 */
export async function resetIssues(api: SentryApi): Promise<ResetOutcome> {
  const issueIds = await api.unresolvedIssueIds();
  if (issueIds.length === 0) return { action: "none" };
  await api.resolveIssues(issueIds);
  return { action: "resolved", issueIds };
}
