import { describe, expect, it } from "vitest";
import type { HttpFetch } from "./ports";
import { SentryApi, SentryMetrics } from "./sentry-api";

const NOW = Date.parse("2026-11-25T17:05:30Z");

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

describe("SentryMetrics", () => {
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
});
