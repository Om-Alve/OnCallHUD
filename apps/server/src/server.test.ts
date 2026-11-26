import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type IncidentIn, parseServerMessage, type ServerMessage } from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadConfig } from "./config";
import { createFakePorts, type FakePorts } from "./fakes";
import { FIXTURE_PATH, signSentryBody } from "./sentry";
import { type RunningServer, startServer } from "./server";
import { MemoryStateStore } from "./state";

const SECRET = "test-secret";
const fixture = readFileSync(FIXTURE_PATH, "utf8");

let running: RunningServer | undefined;
const sockets: WebSocket[] = [];

let demoApp: Server | undefined;

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await running?.close();
  running = undefined;
  await new Promise((done) => (demoApp ? demoApp.close(done) : done(undefined)));
  demoApp = undefined;
});

/** A stand-in for demo/checkout-api: every checkout of a new cart crashes with a 500. */
async function startDemoApp(): Promise<{ url: string; requests: string[] }> {
  const requests: string[] = [];
  let carts = 0;
  demoApp = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push(`${request.method} ${request.url} ${body}`.trim());
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/carts") {
        response.writeHead(201).end(JSON.stringify({ id: `cart-${++carts}`, items: [] }));
      } else {
        response.writeHead(500).end(JSON.stringify({ error: "internal server error" }));
      }
    });
  });
  const server = demoApp;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, requests };
}

async function start(
  stepMs = 0,
  env: Record<string, string> = {},
  transcript?: string,
): Promise<{ url: string; ports: FakePorts; logged: string[] }> {
  const config = loadConfig({
    SENTRY_WEBHOOK_SECRET: SECRET,
    PORT: "0",
    FAKE_AGENT_STEP_MS: String(stepMs),
    SERVICES: "checkout-api, auth-api",
    ...env,
  });
  const ports = createFakePorts({ stepMs: config.fakeAgentStepMs, transcript });
  const logged: string[] = [];
  running = await startServer(config, {
    ports,
    now: Date.now,
    state: new MemoryStateStore(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: (message) => logged.push(message),
  });
  return { url: running.url, ports, logged };
}

class HudClient {
  readonly frames: ServerMessage[] = [];
  private waiters: (() => void)[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data) => {
      const parsed = parseServerMessage(JSON.parse(data.toString()));
      if (!parsed.ok) throw new Error(parsed.error);
      this.frames.push(parsed.message);
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async connect(url: string): Promise<HudClient> {
    const socket = new WebSocket(`${url.replace("http", "ws")}/ws/hud`);
    sockets.push(socket);
    const client = new HudClient(socket);
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    await client.waitFor(() => true);
    return client;
  }

  send(frame: unknown): void {
    this.socket.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  async waitFor(
    match: (frame: ServerMessage) => boolean,
    timeoutMs = 2000,
  ): Promise<ServerMessage> {
    const deadline = Date.now() + timeoutMs;
    let seen = 0;
    for (;;) {
      const found = this.frames.slice(seen).find(match);
      if (found) return found;
      seen = this.frames.length;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`No matching frame in ${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  waitForPhase(phase: string, timeoutMs?: number): Promise<ServerMessage> {
    return this.waitFor(
      (frame) => frame.type === "INCIDENT_UPDATE" && frame.incident.phase === phase,
      timeoutMs,
    );
  }

  nextFrame(): Promise<ServerMessage> {
    const count = this.frames.length;
    return this.waitFor(() => this.frames.length > count);
  }

  incidentPhases(): string[] {
    return this.frames.flatMap((frame) =>
      frame.type === "INCIDENT_UPDATE" ? [frame.incident.phase] : [],
    );
  }
}

function postWebhook(
  url: string,
  body: string,
  signature?: string,
  resource = "event_alert",
): Promise<Response> {
  return fetch(`${url}/webhooks/sentry`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sentry-Hook-Resource": resource,
      ...(signature === undefined ? {} : { "Sentry-Hook-Signature": signature }),
    },
    body,
  });
}

async function getActive(url: string): Promise<unknown> {
  return (await fetch(`${url}/api/incidents/active`)).json();
}

/** The active snapshot with its serverTime left open, since each response stamps its own. */
async function activeAnyTime(url: string): Promise<unknown> {
  return { ...((await getActive(url)) as object), serverTime: expect.any(Number) };
}

async function openToReady(url: string): Promise<HudClient> {
  const client = await HudClient.connect(url);
  const response = await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ incidentId: "INC-204" });
  await client.waitForPhase("ready");
  return client;
}

describe("server", () => {
  it("greets a new client with the standby snapshot", async () => {
    const { url } = await start();
    const client = await HudClient.connect(url);
    expect(client.frames).toEqual([
      {
        type: "STANDBY",
        serverTime: expect.any(Number),
        services: ["checkout-api", "auth-api"],
        recent: [],
      },
    ]);
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });

  it("rejects unsigned and wrongly signed webhooks", async () => {
    const { url, ports, logged } = await start();
    const unsigned = await postWebhook(url, fixture);
    const wrong = await postWebhook(url, fixture, signSentryBody(fixture, "other-secret"));
    expect([unsigned.status, wrong.status]).toEqual([401, 401]);
    expect(await getActive(url)).toMatchObject({ type: "STANDBY" });
    expect(ports.fixer.diagnoseCalls).toEqual([]);
    expect(logged).toEqual([
      "sentry webhook: invalid signature",
      "sentry webhook: invalid signature",
    ]);
  });

  it("accepts and ignores a signed installation webhook", async () => {
    const { url, ports, logged } = await start();
    const body = JSON.stringify({ action: "created", data: { installation: { uuid: "i-1" } } });
    const response = await postWebhook(url, body, signSentryBody(body, SECRET), "installation");
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ignored: "installation" });
    expect(await getActive(url)).toMatchObject({ type: "STANDBY" });
    expect(ports.fixer.diagnoseCalls).toEqual([]);
    expect(logged).toEqual(["sentry webhook: installation"]);
  });

  it("streams triage progress until the fix is ready", async () => {
    const { url } = await start();
    const client = await openToReady(url);

    const triaging = client.frames.filter(
      (
        frame,
      ): frame is {
        type: "INCIDENT_UPDATE";
        serverTime: number;
        incident: IncidentIn<"triaging">;
      } => frame.type === "INCIDENT_UPDATE" && frame.incident.phase === "triaging",
    );
    expect([...new Set(triaging.map((frame) => frame.incident.steps.length))]).toEqual([
      0, 1, 2, 3,
    ]);
    const ready = client.frames.at(-1);
    expect(ready?.type === "INCIDENT_UPDATE" && ready.incident).toMatchObject({
      incidentId: "INC-204",
      service: "checkout-api",
      sentryIssueUrl: "https://none-w04.sentry.io/issues/7867363950/",
      phase: "ready",
      diagnosis: { pullRequest: { number: 412, status: "DRAFT" } },
    });
    expect(await getActive(url)).toEqual({ ...ready, serverTime: expect.any(Number) });
  });

  it("answers a duplicate webhook without opening a second incident", async () => {
    const { url } = await start();
    await openToReady(url);
    const response = await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ duplicate: true });
  });

  it("refuses ACCEPT_FIX while triaging", async () => {
    const { url, ports } = await start(100);
    const client = await HudClient.connect(url);
    await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
    await client.waitForPhase("triaging");
    client.send({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    expect(await client.waitFor((frame) => frame.type === "ERROR")).toEqual({
      type: "ERROR",
      code: "illegal_command",
      message: "Claude is still diagnosing. Wait for the fix card.",
    });
    expect(await getActive(url)).toMatchObject({ incident: { phase: "triaging" } });
    expect(ports.sourceControl.mergeCalls).toEqual([]);
  });

  it("answers bad frames and unknown incidents with an error to that client only", async () => {
    const { url } = await start();
    const client = await openToReady(url);
    const other = await HudClient.connect(url);

    client.send("not json");
    expect(await client.nextFrame()).toEqual({
      type: "ERROR",
      code: "bad_frame",
      message: "Frame is not JSON",
    });
    client.send({ type: "REJECT_FIX", incidentId: "INC-999" });
    expect(await client.nextFrame()).toEqual({
      type: "ERROR",
      code: "unknown_incident",
      message: "That incident is no longer active.",
    });
    client.send({ type: "SYNC" });
    expect(await client.nextFrame()).toEqual(await activeAnyTime(url));
    expect(other.frames).toHaveLength(1);
  });

  it("merges after accept, undo and a second accept", { timeout: 6000 }, async () => {
    const { url, ports } = await start();
    const client = await openToReady(url);

    client.send({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    await client.waitForPhase("undo_window");
    client.send({ type: "UNDO_ACCEPT", incidentId: "INC-204" });
    await client.waitFor(
      (frame) =>
        frame.type === "INCIDENT_UPDATE" &&
        frame.incident.phase === "ready" &&
        client.incidentPhases().includes("undo_window"),
    );
    client.send({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    const resolved = await client.waitForPhase("resolved", 4500);

    expect(client.incidentPhases().slice(-6)).toEqual([
      "ready",
      "undo_window",
      "ready",
      "undo_window",
      "executing",
      "resolved",
    ]);
    expect(resolved).toMatchObject({
      incident: { diagnosis: { pullRequest: { number: 412, status: "MERGED" } } },
    });
    expect(ports.sourceControl.mergeCalls).toHaveLength(1);
    expect(await getActive(url)).toMatchObject({
      type: "STANDBY",
      recent: [{ incidentId: "INC-204", service: "checkout-api", outcome: "resolved" }],
    });
  });

  it("closes the PR and escalates on reject", async () => {
    const { url, ports } = await start();
    const client = await openToReady(url);
    client.send({ type: "REJECT_FIX", incidentId: "INC-204" });
    const escalated = await client.waitForPhase("escalated");
    expect(escalated).toMatchObject({
      incident: { diagnosis: { pullRequest: { number: 412, status: "CLOSED" } } },
    });
    expect(ports.sourceControl.closeCalls.map((call) => call.pullRequest.number)).toEqual([412]);
    expect(await getActive(url)).toMatchObject({
      type: "STANDBY",
      recent: [{ incidentId: "INC-204", outcome: "escalated" }],
    });
  });

  it("sends the current incident first to a client that joins mid-incident", async () => {
    const { url } = await start();
    await openToReady(url);
    const late = await HudClient.connect(url);
    expect(late.frames).toEqual([await activeAnyTime(url)]);
    expect(late.frames[0]).toMatchObject({ type: "INCIDENT_UPDATE", incident: { phase: "ready" } });
  });

  it("opens the fixture incident from the fake demo trigger", async () => {
    const { url } = await start();
    const response = await fetch(`${url}/api/demo/trigger-crash`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ mode: "fake", incidentId: "INC-204" });
  });

  it("crashes the demo app in a burst and leaves opening the incident to Sentry", async () => {
    const demo = await startDemoApp();
    const { url } = await start(0, {
      DEMO_APP_URL: demo.url,
      DEMO_CRASH_COUNT: "3",
      DEMO_CRASH_SPREAD_MS: "0",
    });
    const response = await fetch(`${url}/api/demo/trigger-crash`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ mode: "live", crashes: 3 });
    expect([...demo.requests].sort()).toEqual([
      "POST /carts",
      "POST /carts",
      "POST /carts",
      'POST /checkout {"cartId":"cart-1"}',
      'POST /checkout {"cartId":"cart-2"}',
      'POST /checkout {"cartId":"cart-3"}',
    ]);
    expect(await getActive(url)).toMatchObject({ type: "STANDBY" });
  });

  it("answers 502 when the demo app does not crash", async () => {
    const { url } = await start(0, {
      DEMO_APP_URL: "http://localhost:9",
      DEMO_CRASH_COUNT: "2",
      DEMO_CRASH_SPREAD_MS: "0",
    });
    const response = await fetch(`${url}/api/demo/trigger-crash`, { method: "POST" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      mode: "live",
      crashes: 0,
      error: "no crash from http://localhost:9",
    });
  });

  describe("VOICE_TWEAK", () => {
    // 10.5 s of silence, the largest payload the schema allows.
    const capped = "AAAA".repeat(112_000);
    const voice = (pcmBase64: string) => ({
      type: "VOICE_TWEAK",
      incidentId: "INC-204",
      sampleRate: 16000,
      pcmBase64,
    });

    it("is an ERROR while triaging and never reaches the transcriber", async () => {
      const { url, ports } = await start(100);
      const client = await HudClient.connect(url);
      await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
      await client.waitForPhase("triaging");
      client.send(voice("AAAAAA=="));
      expect(await client.waitFor((frame) => frame.type === "ERROR")).toEqual({
        type: "ERROR",
        code: "illegal_command",
        message: "Claude is still diagnosing. Wait for the fix card.",
      });
      expect(ports.transcriber.calls).toEqual([]);
    });

    it("takes 10.5 s of audio in one frame and revises the PR with the transcript", async () => {
      const { url, ports } = await start();
      const client = await openToReady(url);
      client.send(voice(capped));
      const tweaking = await client.waitForPhase("tweaking");
      expect(tweaking).toMatchObject({
        incident: { instruction: "Also log a warning before returning 400" },
      });
      expect(ports.transcriber.calls).toEqual([{ bytes: 336_000, sampleRate: 16000 }]);
      const revised = await client.waitFor(
        (frame) =>
          frame.type === "INCIDENT_UPDATE" &&
          frame.incident.phase === "ready" &&
          frame.incident.diagnosis.proposedFixOneLiner === "Log a warning before returning 400",
      );
      if (revised.type !== "INCIDENT_UPDATE" || revised.incident.phase !== "ready") {
        throw new Error("expected a ready update");
      }
      expect(revised.incident.diagnosis.pullRequest.detail?.lines.slice(0, 6)).toEqual([
        "src/checkout.ts +4 -1",
        "@@ line 82",
        "   const total = priceCart(cart);",
        "-  const first = cart.items[0].price;",
        "+  if (cart.items.length === 0) {",
        '+    console.warn("Also log a warning before returning 400");',
      ]);
      expect(revised.incident.appliedTweaks).toEqual([
        {
          instruction: "Also log a warning before returning 400",
          via: "voice",
          appliedAt: expect.any(Number),
        },
      ]);
    });

    it("says it did not catch that when nothing was heard", async () => {
      const { url } = await start(0, {}, "");
      const client = await openToReady(url);
      client.send(voice("AAAAAA=="));
      expect(await client.waitFor((frame) => frame.type === "ERROR")).toEqual({
        type: "ERROR",
        code: "not_understood",
        message: "Didn't catch that. Hold and speak again.",
      });
      expect(await getActive(url)).toMatchObject({ incident: { phase: "ready" } });
    });
  });
});
