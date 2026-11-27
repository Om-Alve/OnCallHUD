import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { HttpFetch } from "./github";
import {
  clientSecretJwt,
  resetIssues,
  SentryApi,
  SentryMetrics,
  toPerMinuteSeries,
} from "./sentry-api";

// 2026-11-25T17:05:30Z: the window is 16:51:00 to 17:06:00, ending with the current minute.
const NOW = Date.parse("2026-11-25T17:05:30Z");
const START_SECONDS = Date.parse("2026-11-25T16:51:00Z") / 1000;

// Shape of a real events-stats answer for one issue, trimmed to the buckets that matter.
const STATS_RESPONSE = {
  data: [
    [START_SECONDS - 60, [{ count: 99 }]],
    [START_SECONDS, [{ count: 0 }]],
    [START_SECONDS + 8 * 60, [{ count: 1 }]],
    [START_SECONDS + 13 * 60, [{ count: 7 }]],
    [START_SECONDS + 14 * 60, [{ count: 12 }]],
    [START_SECONDS + 15 * 60, [{ count: 50 }]],
  ],
  start: START_SECONDS,
  end: START_SECONDS + 900,
  isMetricsData: false,
};

interface Call {
  method: string;
  url: string;
  body?: string;
  authorization?: string;
}

function fakeFetch(answer: (call: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const authorization = new Headers(init.headers).get("authorization") ?? undefined;
    const call: Call = {
      method: init.method ?? "GET",
      url,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(authorization && !authorization.startsWith("Bearer t") ? { authorization } : {}),
    };
    calls.push(call);
    const { status, body } = answer(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

function api(fetch: HttpFetch): SentryApi {
  return new SentryApi({ auth: { token: "t" }, org: "none-w04", project: "checkout-api", fetch });
}

describe("toPerMinuteSeries", () => {
  it("puts each bucket in its minute and drops buckets outside the window", () => {
    expect(toPerMinuteSeries(STATS_RESPONSE, START_SECONDS * 1000)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 7, 12,
    ]);
  });

  it("returns 15 zeros when Sentry has no buckets yet", () => {
    expect(toPerMinuteSeries({ data: [] }, START_SECONDS * 1000)).toEqual(new Array(15).fill(0));
  });
});

describe("SentryMetrics", () => {
  it("asks events-stats for the issues' errors per minute over the last 15 minutes", async () => {
    const { calls, fetch } = fakeFetch(() => ({ status: 200, body: STATS_RESPONSE }));
    const metrics = new SentryMetrics(api(fetch), () => NOW);
    const series = await metrics.errorRateSeries(["7867363950", "7867363999"]);
    expect(series).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 7, 12]);
    expect(calls).toEqual([
      {
        method: "GET",
        url: "https://sentry.io/api/0/organizations/none-w04/events-stats/?dataset=errors&yAxis=count%28%29&interval=1m&start=2026-11-25T16%3A51%3A00.000Z&end=2026-11-25T17%3A06%3A00.000Z&query=issue.id%3A%5B7867363950%2C7867363999%5D",
      },
    ]);
  });

  it("counts the events after a time to the second, also within that time's minute", async () => {
    // A Sentry that holds these events and answers the Discover count with exact bounds.
    const events = ["16:58:50", "16:59:05", "16:59:40", "17:02:00", "17:05:20"].map((time) =>
      Date.parse(`2026-11-25T${time}Z`),
    );
    const { calls, fetch } = fakeFetch((call) => {
      const url = new URL(call.url);
      const params = url.searchParams;
      if (!url.pathname.endsWith("/organizations/none-w04/events/")) return { status: 404 };
      expect([params.get("dataset"), params.get("field"), params.get("query")]).toEqual([
        "errors",
        "count()",
        "issue.id:[7867363950]",
      ]);
      const start = Date.parse(params.get("start") ?? "");
      const end = Date.parse(params.get("end") ?? "");
      const count = events.filter((at) => at >= start && at <= end).length;
      return { status: 200, body: { data: [{ "count()": count }], meta: {} } };
    });
    const metrics = new SentryMetrics(api(fetch), () => NOW);
    // 16:59:40 is in the same minute as 16:59:10 and counts; 16:59:05 is before it and does not.
    expect(await metrics.eventsSince(["7867363950"], Date.parse("2026-11-25T16:59:10Z"))).toBe(3);
    expect(await metrics.eventsSince(["7867363950"], Date.parse("2026-11-25T17:05:21Z"))).toBe(0);
    expect(calls).toHaveLength(2);
    expect(await metrics.eventsSince(["7867363950"], NOW + 60_000)).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it("fails with the status and Sentry's message", async () => {
    const { fetch } = fakeFetch(() => ({ status: 403, body: { detail: "no access" } }));
    await expect(api(fetch).issuesErrorsPerMinute(["1"], NOW)).rejects.toThrow(
      'Sentry GET organizations/none-w04/events-stats/ answered 403: {"detail":"no access"}',
    );
  });
});

describe("resetIssues", () => {
  const LIST_URL =
    "https://sentry.io/api/0/projects/none-w04/checkout-api/issues/?query=is%3Aunresolved&statsPeriod=&limit=100";
  const MUTATE_URL = "https://sentry.io/api/0/projects/none-w04/checkout-api/issues/?id=11&id=12";

  it("resolves the project's unresolved issues", async () => {
    const { calls, fetch } = fakeFetch((call) =>
      call.method === "GET"
        ? { status: 200, body: [{ id: "11" }, { id: "12" }] }
        : { status: 200, body: { status: "resolved" } },
    );
    expect(await resetIssues(api(fetch))).toEqual({ action: "resolved", issueIds: ["11", "12"] });
    expect(calls).toEqual([
      { method: "GET", url: LIST_URL },
      { method: "PUT", url: MUTATE_URL, body: '{"status":"resolved"}' },
    ]);
  });

  it("does nothing when no issue is open", async () => {
    const { calls, fetch } = fakeFetch(() => ({ status: 200, body: [] }));
    expect(await resetIssues(api(fetch))).toEqual({ action: "none" });
    expect(calls).toHaveLength(1);
  });
});

describe("clientSecretJwt", () => {
  it("signs the client id with the client secret, valid for one minute", () => {
    const jwt = clientSecretJwt("client-1", "secret-1", NOW);
    const [header = "", claims = "", signature] = jwt.split(".");
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decode(claims)).toMatchObject({
      iss: "client-1",
      sub: "client-1",
      iat: 1795626330,
      exp: 1795626390,
    });
    expect(signature).toBe(
      createHmac("sha256", "secret-1").update(`${header}.${claims}`).digest("base64url"),
    );
  });
});

describe("SentryApi with an installation", () => {
  const MINT_URL = "https://sentry.io/api/0/sentry-app-installations/inst-1/authorizations/";

  function mintingApi(answer: (call: Call, mints: number) => { status: number; body?: unknown }) {
    let mints = 0;
    let clock = NOW;
    const { calls, fetch } = fakeFetch((call) => {
      if (call.url === MINT_URL) {
        mints += 1;
        return {
          status: 201,
          body: {
            token: `minted-${mints}`,
            expiresAt: new Date(clock + 8 * 3600_000).toISOString(),
          },
        };
      }
      return answer(call, mints);
    });
    const sentry = new SentryApi({
      auth: { clientId: "client-1", clientSecret: "secret-1", installationId: "inst-1" },
      org: "none-w04",
      project: "checkout-api",
      fetch,
      now: () => clock,
    });
    const used = () =>
      calls.map((call) =>
        call.url === MINT_URL
          ? `mint ${JSON.parse(call.body ?? "{}").grant_type}`
          : `${call.method} ${call.authorization}`,
      );
    return { sentry, used, advance: (ms: number) => (clock += ms) };
  }

  it("mints one token for concurrent calls and reuses it", async () => {
    const { sentry, used } = mintingApi(() => ({ status: 200, body: [] }));
    await Promise.all([sentry.unresolvedIssueIds(), sentry.unresolvedIssueIds()]);
    await sentry.unresolvedIssueIds();
    expect(used()).toEqual([
      "mint urn:sentry:params:oauth:grant-type:jwt-bearer",
      "GET Bearer minted-1",
      "GET Bearer minted-1",
      "GET Bearer minted-1",
    ]);
  });

  it("mints again and retries once when Sentry revoked the token", async () => {
    const { sentry, used } = mintingApi((call) =>
      call.authorization === "Bearer minted-1"
        ? { status: 401, body: { detail: "Invalid token" } }
        : { status: 200, body: [{ id: "11" }] },
    );
    expect(await sentry.unresolvedIssueIds()).toEqual(["11"]);
    expect(used()).toEqual([
      "mint urn:sentry:params:oauth:grant-type:jwt-bearer",
      "GET Bearer minted-1",
      "mint urn:sentry:params:oauth:grant-type:jwt-bearer",
      "GET Bearer minted-2",
    ]);
  });

  it("mints again a minute before the token expires", async () => {
    const { sentry, used, advance } = mintingApi(() => ({ status: 200, body: [] }));
    await sentry.unresolvedIssueIds();
    advance(8 * 3600_000 - 61_000);
    await sentry.unresolvedIssueIds();
    advance(2_000);
    await sentry.unresolvedIssueIds();
    expect(used()).toEqual([
      "mint urn:sentry:params:oauth:grant-type:jwt-bearer",
      "GET Bearer minted-1",
      "GET Bearer minted-1",
      "mint urn:sentry:params:oauth:grant-type:jwt-bearer",
      "GET Bearer minted-2",
    ]);
  });

  it("names the mint call when Sentry refuses it", async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: { detail: "Invalid client" } }));
    const sentry = new SentryApi({
      auth: { clientId: "c", clientSecret: "s", installationId: "inst-1" },
      org: "none-w04",
      project: "checkout-api",
      fetch,
    });
    await expect(sentry.unresolvedIssueIds()).rejects.toThrow(
      'Sentry POST sentry-app-installations/inst-1/authorizations/ answered 401: {"detail":"Invalid client"}',
    );
  });
});
