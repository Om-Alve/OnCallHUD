import { describe, expect, it } from "vitest";
import type { HttpFetch } from "./github";
import { resetIssues, SentryApi, SentryMetrics, toPerMinuteSeries } from "./sentry-api";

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
}

function fakeFetch(answer: (call: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const call: Call = {
      method: init.method ?? "GET",
      url,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
    };
    calls.push(call);
    const { status, body } = answer(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

function api(fetch: HttpFetch): SentryApi {
  return new SentryApi({ token: "t", org: "none-w04", project: "checkout-api", fetch });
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
  it("asks events-stats for the issue's errors per minute over the last 15 minutes", async () => {
    const { calls, fetch } = fakeFetch(() => ({ status: 200, body: STATS_RESPONSE }));
    const metrics = new SentryMetrics(api(fetch), () => NOW);
    const series = await metrics.errorRateSeries({
      issueId: "7867363950",
      service: "checkout-api",
      title: "TypeError",
      culprit: "",
      issueUrl: "",
      level: "error",
    });
    expect(series).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 7, 12]);
    expect(calls).toEqual([
      {
        method: "GET",
        url: "https://sentry.io/api/0/organizations/none-w04/events-stats/?dataset=errors&yAxis=count%28%29&interval=1m&start=2026-11-25T16%3A51%3A00.000Z&end=2026-11-25T17%3A06%3A00.000Z&query=issue.id%3A7867363950",
      },
    ]);
  });

  it("fails with the status and Sentry's message", async () => {
    const { fetch } = fakeFetch(() => ({ status: 403, body: { detail: "no access" } }));
    await expect(api(fetch).issueErrorsPerMinute("1", NOW)).rejects.toThrow(
      'Sentry GET organizations/none-w04/events-stats/ answered 403: {"detail":"no access"}',
    );
  });
});

describe("resetIssues", () => {
  const LIST_URL =
    "https://sentry.io/api/0/projects/none-w04/checkout-api/issues/?query=is%3Aunresolved&statsPeriod=&limit=100";
  const MUTATE_URL = "https://sentry.io/api/0/projects/none-w04/checkout-api/issues/?id=11&id=12";

  it("deletes the project's unresolved issues", async () => {
    const { calls, fetch } = fakeFetch((call) =>
      call.method === "GET" ? { status: 200, body: [{ id: "11" }, { id: "12" }] } : { status: 204 },
    );
    expect(await resetIssues(api(fetch))).toEqual({ action: "deleted", issueIds: ["11", "12"] });
    expect(calls).toEqual([
      { method: "GET", url: LIST_URL },
      { method: "DELETE", url: MUTATE_URL },
    ]);
  });

  it("resolves them when the token may not delete", async () => {
    const { calls, fetch } = fakeFetch((call) => {
      if (call.method === "GET") return { status: 200, body: [{ id: "11" }, { id: "12" }] };
      if (call.method === "DELETE") return { status: 403, body: { detail: "forbidden" } };
      return { status: 200, body: { status: "resolved" } };
    });
    expect(await resetIssues(api(fetch))).toEqual({ action: "resolved", issueIds: ["11", "12"] });
    expect(calls.at(-1)).toEqual({ method: "PUT", url: MUTATE_URL, body: '{"status":"resolved"}' });
  });

  it("does nothing when no issue is open", async () => {
    const { calls, fetch } = fakeFetch(() => ({ status: 200, body: [] }));
    expect(await resetIssues(api(fetch))).toEqual({ action: "none" });
    expect(calls).toHaveLength(1);
  });
});
