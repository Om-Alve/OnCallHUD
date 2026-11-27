import { readFileSync } from "node:fs";
import type { AlertFacts } from "@oncall-hud/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config";
import { DeviceRegistry, MemoryDeviceStore } from "./devices";
import { createFakePorts } from "./fakes";
import type { HttpFetch } from "./github";
import { FIXTURE_PATH, loadFixtureAlert, signSentryBody } from "./sentry";
import { SentryApi } from "./sentry-api";
import { alertFromIssue, FakeAlertSource, SentryIssuePoller } from "./sentry-poller";
import { type RunningServer, startServer } from "./server";
import { MemoryStateStore } from "./state";

// Real answers of Sentry's API for the demo issue, trimmed: an issue from the org issue list
// and the latest event of that issue.
const ISSUE = JSON.parse(
  readFileSync(new URL("../fixtures/sentry-api-issue.json", import.meta.url), "utf8"),
);
const LATEST_EVENT = JSON.parse(
  readFileSync(new URL("../fixtures/sentry-api-latest-event.json", import.meta.url), "utf8"),
);

const START = Date.parse("2026-11-27T10:00:00Z");
const BEFORE_START = "2026-11-25T18:13:23.026000Z";
const AFTER_START = "2026-11-27T10:00:03.500000Z";

type Substatus = "new" | "regressed" | "ongoing" | "escalating";

function issue(id: string, substatus: Substatus, firstSeen = BEFORE_START) {
  return {
    ...ISSUE,
    id,
    status: "unresolved",
    substatus,
    firstSeen,
    permalink: `https://none-w04.sentry.io/issues/${id}/`,
  };
}

/** A fake Sentry: the issue list it answers is whatever the test last set. */
function fakeSentry() {
  const state = {
    unresolved: [] as ReturnType<typeof issue>[],
    listStatus: 200,
    eventStatus: 200,
    listCalls: 0,
    eventCalls: [] as string[],
    listUrls: [] as string[],
    listStartedAt: [] as number[],
    listLatencyMs: 0,
  };
  const fetch: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    const latest = /\/issues\/(\d+)\/events\/latest\/$/.exec(path);
    if (latest?.[1]) {
      state.eventCalls.push(latest[1]);
      if (state.eventStatus !== 200) return new Response("{}", { status: state.eventStatus });
      return new Response(JSON.stringify({ ...LATEST_EVENT, groupID: latest[1] }));
    }
    state.listCalls += 1;
    state.listStartedAt.push(Date.now());
    if (state.listLatencyMs > 0) await new Promise((done) => setTimeout(done, state.listLatencyMs));
    state.listUrls.push(url);
    if (state.listStatus === 0) throw new TypeError("fetch failed");
    if (state.listStatus !== 200) {
      return new Response(
        JSON.stringify({ detail: "You are attempting to use this endpoint too frequently." }),
        {
          status: state.listStatus,
        },
      );
    }
    return new Response(JSON.stringify(state.unresolved));
  };
  const api = new SentryApi({
    auth: { token: "t" },
    org: "none-w04",
    project: "checkout-api",
    fetch,
  });
  return { state, api };
}

function startPoller(api: SentryApi, intervalMs = 1000) {
  const opened: AlertFacts[] = [];
  const logged: string[] = [];
  const poller = new SentryIssuePoller({ api, intervalMs, log: (message) => logged.push(message) });
  const stop = poller.start((alert) => opened.push(alert));
  return { opened, logged, stop };
}

describe("alertFromIssue", () => {
  it("builds the alert the webhook builds, from the issue and its latest event", () => {
    const alert = alertFromIssue(issue("7867467117", "regressed"), LATEST_EVENT);
    expect(alert).toEqual({
      issueId: "7867467117",
      service: "checkout-api",
      title: "TypeError: Cannot read properties of undefined (reading 'price')",
      culprit: "POST /checkout",
      issueUrl: "https://none-w04.sentry.io/issues/7867467117/",
      level: "error",
      environment: "production",
      release: "checkout-api@2.14.3",
      firstSeenAt: Date.parse("2026-11-26T07:12:54.122Z"),
      stack: expect.any(Array),
    });
    expect(alert.stack?.[0]).toEqual({
      file: "/Users/om/.t3/projects/even-realities-hackathon/oncall-hud/demo/checkout-api/src/checkout.ts",
      line: 70,
      function: "firstItemPromotion",
      inApp: true,
    });
    expect(alert.stack?.filter((frame) => frame.inApp).map((frame) => frame.line)).toEqual([
      70, 76, 69,
    ]);
    expect(Object.keys(alert).sort()).toEqual(Object.keys(loadFixtureAlert()).sort());
  });

  it("dates a new issue from its first event", () => {
    const alert = alertFromIssue(issue("1", "new", AFTER_START), LATEST_EVENT);
    expect(alert.firstSeenAt).toBe(Date.parse(AFTER_START));
  });
});

describe("SentryIssuePoller", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for the project's unresolved issues, newest first, without stats", async () => {
    const { state, api } = fakeSentry();
    const { stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    const url = new URL(state.listUrls[0] ?? "");
    expect(url.pathname).toBe("/api/0/organizations/none-w04/issues/");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      query: "is:unresolved project:checkout-api",
      sort: "date",
      groupStatsPeriod: "",
    });
  });

  it("polls once per interval and opens an incident when an issue regresses, once", async () => {
    const { state, api } = fakeSentry();
    const { opened, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(state.listCalls).toBe(4);
    expect(opened).toEqual([]);

    state.unresolved = [issue("42", "regressed")];
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened.map((alert) => alert.issueId)).toEqual(["42"]);

    // More events of the same issue, and the list still shows it: nothing new to open.
    await vi.advanceTimersByTimeAsync(5000);
    state.unresolved = [issue("42", "ongoing")];
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened).toHaveLength(1);
    stop();
  });

  it("does not open the issues that were already unresolved when it started", async () => {
    const { state, api } = fakeSentry();
    state.unresolved = [issue("1", "regressed"), issue("2", "new"), issue("3", "ongoing")];
    const { opened, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened).toEqual([]);
    expect(state.eventCalls).toEqual([]);
    stop();
  });

  it("opens on the first poll an issue first seen after it started", async () => {
    const { state, api } = fakeSentry();
    state.unresolved = [issue("7", "new", AFTER_START), issue("1", "regressed")];
    const { opened, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    expect(opened.map((alert) => alert.issueId)).toEqual(["7"]);
    stop();
  });

  it("opens again after demo:reset resolves the issue and the next crash regresses it", async () => {
    const { state, api } = fakeSentry();
    const { opened, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    state.unresolved = [issue("42", "regressed")];
    await vi.advanceTimersByTimeAsync(1000);
    state.unresolved = [];
    await vi.advanceTimersByTimeAsync(1000);
    state.unresolved = [issue("42", "regressed")];
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(opened.map((alert) => alert.issueId)).toEqual(["42", "42"]);
    stop();
  });

  it("does not open the open issue again after a restart", async () => {
    const { state, api } = fakeSentry();
    const first = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    state.unresolved = [issue("42", "regressed")];
    await vi.advanceTimersByTimeAsync(1000);
    first.stop();
    expect(first.opened).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2000);
    const second = startPoller(api);
    await vi.advanceTimersByTimeAsync(5000);
    expect(second.opened).toEqual([]);
    second.stop();
  });

  it("starts a poll every interval however long Sentry takes to answer", async () => {
    const { state, api } = fakeSentry();
    state.listLatencyMs = 450;
    const { stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(4000);
    stop();
    expect(state.listStartedAt.map((at) => at - START)).toEqual([0, 1000, 2000, 3000, 4000]);
  });

  it("stops polling when stopped", async () => {
    const { state, api } = fakeSentry();
    const { stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.listCalls).toBe(1);
  });

  it("backs off on 429, logs it once, and returns to its interval when Sentry answers", async () => {
    const { state, api } = fakeSentry();
    state.listStatus = 429;
    const { logged, stop } = startPoller(api);
    // Polls at 0, then 2, 4, 8 and 16 s later: 0, 2, 6, 14, 30.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(state.listCalls).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.listCalls).toBe(5);
    // The delay stops doubling at 30 s.
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.listCalls).toBe(7);
    expect(logged).toEqual([
      expect.stringMatching(
        /^sentry poll: Sentry GET organizations\/none-w04\/issues\/ answered 429/,
      ),
    ]);

    state.listStatus = 200;
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(state.listCalls).toBe(11);
    expect(logged.at(-1)).toBe("sentry poll: working again after 7 failed polls");
    stop();
  });

  it("survives a network failure and logs a changed reason", async () => {
    const { state, api } = fakeSentry();
    state.listStatus = 0;
    const { logged, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    state.listStatus = 500;
    await vi.advanceTimersByTimeAsync(4000);
    await vi.advanceTimersByTimeAsync(8000);
    expect(logged).toEqual([
      "sentry poll: fetch failed; retrying with backoff up to 30 s",
      expect.stringMatching(
        /^sentry poll: Sentry GET organizations\/none-w04\/issues\/ answered 500/,
      ),
    ]);
    stop();
  });

  it("opens the issue on a later poll when its latest event could not be read", async () => {
    const { state, api } = fakeSentry();
    const { opened, stop } = startPoller(api);
    await vi.advanceTimersByTimeAsync(0);
    state.unresolved = [issue("42", "regressed")];
    state.eventStatus = 404;
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened).toEqual([]);
    state.eventStatus = 200;
    await vi.advanceTimersByTimeAsync(2000);
    expect(opened.map((alert) => alert.issueId)).toEqual(["42"]);
    expect(state.eventCalls).toEqual(["42", "42"]);
    stop();
  });

  it("keeps polling when opening the incident throws", async () => {
    const { state, api } = fakeSentry();
    const logged: string[] = [];
    const poller = new SentryIssuePoller({
      api,
      intervalMs: 1000,
      log: (message) => logged.push(message),
    });
    const stop = poller.start(() => {
      throw new Error("boom");
    });
    await vi.advanceTimersByTimeAsync(0);
    state.unresolved = [issue("42", "regressed")];
    await vi.advanceTimersByTimeAsync(3000);
    expect(state.listCalls).toBe(4);
    expect(state.eventCalls).toEqual(["42"]);
    expect(logged).toContain("sentry poll: opening an incident for 42 failed");
    stop();
  });
});

describe("the poller and the webhook together", () => {
  let running: RunningServer | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  it("go through one intake, so the webhook for the issue the poller opened only counts it", async () => {
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "test-secret",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      PORT: "0",
      FAKE_AGENT_STEP_MS: "60000",
    });
    const logged: string[] = [];
    running = await startServer(config, {
      ports: createFakePorts({ stepMs: config.fakeAgentStepMs }),
      devices: new DeviceRegistry(new MemoryDeviceStore(), Date.now),
      now: Date.now,
      state: new MemoryStateStore(),
      setTimer: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      log: (message) => logged.push(message),
    });
    const service = running.service;
    const webhookIssueId = loadFixtureAlert().issueId;
    const { state, api } = fakeSentry();
    const poller = new SentryIssuePoller({ api, intervalMs: 5, log: () => {} });
    const stop = poller.start((alert) => service.receiveAlert(alert));
    await vi.waitFor(() => expect(state.listCalls).toBeGreaterThan(0));
    state.unresolved = [issue(webhookIssueId, "regressed")];
    await vi.waitFor(() => expect(service.board().incidents).toHaveLength(1));

    const body = readFileSync(FIXTURE_PATH, "utf8");
    const response = await fetch(`${running.url}/webhooks/sentry`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sentry-hook-resource": "event_alert",
        "sentry-hook-signature": signSentryBody(body, "test-secret"),
      },
      body,
    });
    expect(await response.json()).toEqual({ incidentId: "INC-204", outcome: "seen" });
    const calls = state.listCalls;
    await vi.waitFor(() => expect(state.listCalls).toBeGreaterThan(calls + 2));
    stop();
    expect(state.eventCalls).toEqual([webhookIssueId]);
    expect(service.board().incidents).toMatchObject([
      { incidentId: "INC-204", issues: [{ issueId: webhookIssueId, events: 2 }] },
    ]);
  });
});

describe("FakeAlertSource", () => {
  it("hands an emitted alert to the opener while started", () => {
    const source = new FakeAlertSource();
    const opened: AlertFacts[] = [];
    const stop = source.start((alert) => opened.push(alert));
    const alert = loadFixtureAlert();
    source.emit(alert);
    stop();
    source.emit(alert);
    expect(opened).toEqual([alert]);
  });
});
