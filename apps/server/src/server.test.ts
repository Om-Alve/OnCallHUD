import { readFileSync } from "node:fs";
import { type IncidentIn, parseServerMessage, type ServerMessage } from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadConfig } from "./config";
import { createFakePorts, type FakePorts } from "./fakes";
import { FIXTURE_PATH, signSentryBody } from "./sentry";
import { type RunningServer, startServer } from "./server";

const SECRET = "test-secret";
const fixture = readFileSync(FIXTURE_PATH, "utf8");

let running: RunningServer | undefined;
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await running?.close();
  running = undefined;
});

async function start(stepMs = 0, transcript?: string): Promise<{ url: string; ports: FakePorts }> {
  const config = loadConfig({
    SENTRY_WEBHOOK_SECRET: SECRET,
    PORT: "0",
    FAKE_AGENT_STEP_MS: String(stepMs),
    SERVICES: "checkout-api, auth-api",
  });
  const ports = createFakePorts({ stepMs: config.fakeAgentStepMs, transcript });
  running = await startServer(config, {
    ports,
    now: Date.now,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: () => {},
  });
  return { url: running.url, ports };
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

function postWebhook(url: string, body: string, signature?: string): Promise<Response> {
  return fetch(`${url}/webhooks/sentry`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sentry-Hook-Resource": "event_alert",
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
    const { url, ports } = await start();
    const unsigned = await postWebhook(url, fixture);
    const wrong = await postWebhook(url, fixture, signSentryBody(fixture, "other-secret"));
    expect([unsigned.status, wrong.status]).toEqual([401, 401]);
    expect(await getActive(url)).toMatchObject({ type: "STANDBY" });
    expect(ports.fixer.diagnoseCalls).toEqual([]);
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
      message: "ACCEPT_FIX is not allowed while triaging",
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
      message: "INC-999 is not the active incident",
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
        message: "VOICE_TWEAK is not allowed while triaging",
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
      expect(
        await client.waitFor(
          (frame) =>
            frame.type === "INCIDENT_UPDATE" &&
            frame.incident.phase === "ready" &&
            frame.incident.diagnosis.proposedFixOneLiner === "Log a warning before returning 400",
        ),
      ).toBeDefined();
    });

    it("says it did not catch that when nothing was heard", async () => {
      const { url } = await start(0, "");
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
