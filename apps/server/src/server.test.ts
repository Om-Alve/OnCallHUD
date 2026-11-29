import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import {
  type BoardMessage,
  bearer,
  type DeviceIdentity,
  hudSocketProtocols,
  type Incident,
  parseServerMessage,
  type ServerMessage,
} from "@oncall-hud/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { loadConfig } from "./config";
import { DeviceRegistry, MemoryDeviceStore } from "./devices";
import { createFakePorts, type FakePorts } from "./fakes";
import type { OncallView } from "./oncall-view";
import { pairDevice } from "./owner-client";
import { FIXTURE_PATH, signSentryBody } from "./sentry";
import { type RunningServer, startServer } from "./server";
import { MemoryStateStore } from "./state";

const SECRET = "test-secret";
const OWNER_SECRET = "0123456789abcdef0123456789abcdef";
const DEVICE_NAME = "Test G2";
/** The device token of the glasses start() paired. */
let token = "";
let device: DeviceIdentity;
const auth = () => bearer(token);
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

/** A stand-in for demo/checkout-api: every request but a new cart crashes with a 500. */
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
    OWNER_SECRET,
    PORT: "0",
    FAKE_AGENT_STEP_MS: String(stepMs),
    ...env,
  });
  const ports = createFakePorts({ stepMs: config.fakeAgentStepMs, transcript });
  const logged: string[] = [];
  running = await startServer(config, {
    ports,
    devices: new DeviceRegistry(new MemoryDeviceStore(), Date.now),
    now: Date.now,
    state: new MemoryStateStore(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: (message) => logged.push(message),
  });
  ({ token, device } = await pairDevice(running.url, OWNER_SECRET, DEVICE_NAME));
  logged.splice(0);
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

  static async connect(url: string, as = token): Promise<HudClient> {
    const socket = new WebSocket(`${url.replace("http", "ws")}/ws/hud`, hudSocketProtocols(as));
    sockets.push(socket);
    const client = new HudClient(socket);
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    await client.waitFor(() => true);
    return client;
  }

  /** Resolves with the close code and reason when the server closes the socket. */
  closed(): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) =>
      this.socket.once("close", (code, reason) => resolve({ code, reason: String(reason) })),
    );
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

  /** The first board on which the incident is in this phase, open or closed. */
  async waitForPhase(incidentId: string, phase: string, timeoutMs?: number): Promise<BoardMessage> {
    const frame = await this.waitFor(
      (candidate) => candidate.type === "BOARD" && phaseOn(candidate, incidentId) === phase,
      timeoutMs,
    );
    if (frame.type !== "BOARD") throw new Error("expected a board");
    return frame;
  }

  nextFrame(): Promise<ServerMessage> {
    const count = this.frames.length;
    return this.waitFor(() => this.frames.length > count);
  }

  /** The incident's phase on each board, with repeats of the same phase dropped. */
  phasesOf(incidentId: string): string[] {
    const phases = this.frames.flatMap((frame) =>
      frame.type === "BOARD" ? [phaseOn(frame, incidentId) ?? "absent"] : [],
    );
    return phases.filter((phase, index) => phase !== phases[index - 1]);
  }
}

function phaseOn(board: BoardMessage, incidentId: string): string | undefined {
  return (
    board.incidents.find((incident) => incident.incidentId === incidentId)?.stage.phase ??
    board.recent.find((closed) => closed.incidentId === incidentId)?.stage.phase
  );
}

function openOn(board: ServerMessage | undefined, incidentId: string): Incident {
  const found =
    board?.type === "BOARD"
      ? board.incidents.find((incident) => incident.incidentId === incidentId)
      : undefined;
  if (!found) throw new Error(`${incidentId} is not open on ${JSON.stringify(board)}`);
  return found;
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
  return (await fetch(`${url}/api/incidents/active`, { headers: auth() })).json();
}

/** The active snapshot with its serverTime left open, since each response stamps its own. */
async function activeAnyTime(url: string): Promise<unknown> {
  return { ...((await getActive(url)) as object), serverTime: expect.any(Number) };
}

const ARTIFACT = fileURLToPath(
  new URL("../../../artifacts/server/crash-to-resolved.json", import.meta.url),
);
/** Wall-clock fields: every `…At`, serverTime, watchUntil and undoDeadline. */
const CLOCK_FIELD = /At$|^serverTime$|^watchUntil$|^undoDeadline$/;

/**
 * Writes the run for a person to check, the same bytes on every run: wall-clock numbers become
 * "<time>" and the device id pairing drew at random becomes "<device>".
 */
function writeArtifact(run: unknown): void {
  const text = JSON.stringify(
    run,
    (key, value) => (typeof value === "number" && CLOCK_FIELD.test(key) ? "<time>" : value),
    2,
  ).replaceAll(device.deviceId, "<device>");
  mkdirSync(dirname(ARTIFACT), { recursive: true });
  writeFileSync(ARTIFACT, `${text}\n`);
}

async function openToReady(url: string): Promise<HudClient> {
  const client = await HudClient.connect(url);
  const response = await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ incidentId: "INC-204", outcome: "opened" });
  await client.waitForPhase("INC-204", "ready");
  return client;
}

/** The ACCEPT the lens sends for the proposal it shows on the latest board. */
function acceptFrame(client: HudClient, incidentId: string) {
  const latest = [...client.frames].reverse().find((frame) => frame.type === "BOARD");
  const stage = openOn(latest, incidentId).stage;
  if (stage.phase !== "ready" || stage.fix?.status !== "tested") throw new Error("no tested fix");
  return {
    type: "ACCEPT",
    incidentId,
    proposal: "fix",
    headSha: stage.fix.proposal.pullRequest.headSha,
  };
}

async function triggerCrash(url: string, crash?: string): Promise<Response> {
  return fetch(`${url}/api/demo/trigger-crash`, {
    method: "POST",
    headers: auth(),
    ...(crash === undefined ? {} : { body: JSON.stringify({ crash }) }),
  });
}

/** The HTTP status an upgrade gets and every frame that arrives within 300 ms of it. */
async function tryUpgrade(
  url: string,
  protocols?: string[],
): Promise<{ status: number; frames: string[] }> {
  const socket = new WebSocket(`${url.replace("http", "ws")}/ws/hud`, protocols);
  sockets.push(socket);
  const frames: string[] = [];
  socket.on("message", (data) => frames.push(String(data)));
  const status = await new Promise<number>((resolve) => {
    socket.once("open", () => resolve(101));
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.once("error", () => resolve(0));
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { status, frames };
}

describe("device tokens", () => {
  it("refuse an upgrade without a token or with an unknown one, before any frame", async () => {
    const { url } = await start();
    expect(await tryUpgrade(url)).toEqual({ status: 401, frames: [] });
    expect(await tryUpgrade(url, ["oncall-hud"])).toEqual({ status: 401, frames: [] });
    expect(await tryUpgrade(url, hudSocketProtocols("fedcba9876543210fedcba9876543210"))).toEqual({
      status: 401,
      frames: [],
    });
    // The token alone, without the protocol name, is refused too.
    expect(await tryUpgrade(url, [`oncall-hud-token.${token}`])).toEqual({
      status: 401,
      frames: [],
    });
  });

  it("open the socket for a paired device and answer with the protocol name alone", async () => {
    const { url } = await start();
    const socket = new WebSocket(`${url.replace("http", "ws")}/ws/hud`, hudSocketProtocols(token));
    sockets.push(socket);
    const first = await new Promise<string>((resolve) =>
      socket.once("message", (data) => resolve(String(data))),
    );
    expect(socket.protocol).toBe("oncall-hud");
    expect(JSON.parse(first)).toMatchObject({ type: "BOARD", incidents: [] });
  });

  it("are required on every /api route, which says why it refused", async () => {
    const { url, ports } = await start();
    const routes = [
      { method: "GET", path: "/api/incidents/active" },
      { method: "GET", path: "/api/device" },
      { method: "GET", path: "/api/oncall" },
      { method: "POST", path: "/api/demo/trigger-crash" },
    ];
    for (const [headers, refusal] of [
      [{}, "missing_token"],
      [bearer("fedcba9876543210fedcba9876543210"), "unknown_device"],
      [{ Authorization: token }, "missing_token"],
      [bearer(OWNER_SECRET), "unknown_device"],
    ] as const) {
      for (const { method, path } of routes) {
        const response = await fetch(`${url}${path}`, { method, headers });
        expect([path, response.status, await response.json()]).toEqual([
          path,
          401,
          { error: refusal },
        ]);
      }
    }
    expect(ports.workshop.calls).toEqual([]);
    expect(await getActive(url)).toMatchObject({ type: "BOARD", incidents: [] });
    expect(await (await fetch(`${url}/api/device`, { headers: auth() })).json()).toEqual({
      device: { deviceId: device.deviceId, name: DEVICE_NAME },
    });
  });

  it("answer the plugin's preflight without a token and keep /healthz open", async () => {
    const { url } = await start();
    const preflight = await fetch(`${url}/api/incidents/active`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5183",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toBe("Authorization");
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET,POST");
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });

  it("stop working the moment the owner revokes the device, closing its socket", async () => {
    const { url } = await start();
    const client = await HudClient.connect(url);
    const closed = client.closed();
    const revoked = await fetch(`${url}/owner/api/devices/${device.deviceId}/revoke`, {
      method: "POST",
      headers: bearer(OWNER_SECRET),
    });
    expect(revoked.status).toBe(200);
    expect(await closed).toEqual({ code: 4401, reason: "device_revoked" });
    const api = await fetch(`${url}/api/incidents/active`, { headers: auth() });
    expect([api.status, await api.json()]).toEqual([401, { error: "device_revoked" }]);
    expect(await tryUpgrade(url, hudSocketProtocols(token))).toEqual({ status: 401, frames: [] });
  });

  it("revoke one device and leave another paired device connected", async () => {
    const { url } = await start();
    const first = await HudClient.connect(url);
    const other = await pairDevice(url, OWNER_SECRET, "Spare G2");
    const firstClosed = first.closed();
    await fetch(`${url}/owner/api/devices/${other.device.deviceId}/revoke`, {
      method: "POST",
      headers: bearer(OWNER_SECRET),
    });
    expect(
      (await fetch(`${url}/api/incidents/active`, { headers: bearer(other.token) })).status,
    ).toBe(401);
    first.send({ type: "SYNC" });
    await first.nextFrame();
    expect(
      await Promise.race([firstClosed, new Promise((r) => setTimeout(() => r("open"), 200))]),
    ).toBe("open");
  });

  it("never appear in the server's log or in an answer's headers", async () => {
    const { url, logged } = await start();
    const second = await pairDevice(url, OWNER_SECRET, "Spare G2");
    const client = await HudClient.connect(url);
    client.send({ type: "REJECT", incidentId: "INC-404" });
    await client.nextFrame();
    const api = await fetch(`${url}/api/incidents/active`, { headers: auth() });
    expect(logged.join("\n")).not.toContain(token);
    expect(logged.join("\n")).not.toContain(second.token);
    expect([...api.headers.values()].join("\n")).not.toContain(token);
  });

  it("stamp each command with the device of the socket that sent it, not the one it claims", async () => {
    const { url, ports } = await start(0, { WATCH_MS: "60000", WATCH_GRACE_MS: "1000" });
    const client = await openToReady(url);
    client.send({
      ...acceptFrame(client, "INC-204"),
      device: { deviceId: "dev_forged", name: "Mallory" },
    });
    const undo = await client.waitForPhase("INC-204", "undo_window");
    expect(openOn(undo, "INC-204").stage).toMatchObject({ phase: "undo_window", by: device });
    const watching = await client.waitForPhase("INC-204", "watching", 6000);
    expect(openOn(watching, "INC-204").stage).toMatchObject({ merged: { acceptedBy: device } });
    expect(ports.sourceControl.mergeNotes).toEqual([
      `Approved on OnCall HUD from Test G2 (device ${device.deviceId}).`,
    ]);
    await vi.waitFor(() =>
      expect(
        ports.chat
          .flatMap((chat) => chat.posts)
          .map((post) => post.text)
          .join("\n"),
      ).toContain("(PR #412) from Test G2 — merged"),
    );
  });

  it("stamp a reject with the device, for the escalation message", async () => {
    const { url, ports } = await start();
    const client = await openToReady(url);
    client.send({ type: "REJECT", incidentId: "INC-204" });
    const escalated = await client.waitForPhase("INC-204", "escalated");
    expect(escalated.recent[0]?.stage).toMatchObject({ phase: "escalated", by: device });
    await vi.waitFor(() =>
      expect(
        ports.chat
          .flatMap((chat) => chat.posts)
          .map((post) => post.text)
          .join("\n"),
      ).toContain("rejected the AI proposals for INC-204 from Test G2"),
    );
  });

  it("need OWNER_SECRET at startup", () => {
    const serverDir = fileURLToPath(new URL("../", import.meta.url));
    const started = spawnSync(`${serverDir}node_modules/.bin/tsx`, ["src/main.ts"], {
      cwd: serverDir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SENTRY_WEBHOOK_SECRET: SECRET,
        PORT: "0",
      },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect([started.status, started.stdout]).toEqual([1, ""]);
    expect(started.stderr).toContain("OWNER_SECRET is required");
    expect(() => loadConfig({ SENTRY_WEBHOOK_SECRET: SECRET })).toThrow(
      "OWNER_SECRET is required: it approves the pairing of a pair of glasses and revokes one. Generate it with `openssl rand -hex 32` and set it in .env.",
    );
    expect(() => loadConfig({ SENTRY_WEBHOOK_SECRET: SECRET, OWNER_SECRET: "short" })).toThrow(
      "OWNER_SECRET must be 32 to 256 letters, digits, - or _. Generate it with `openssl rand -hex 32`.",
    );
  });
});

describe("the phone page", () => {
  const chatText = (ports: FakePorts) =>
    ports.chat
      .flatMap((chat) => chat.posts)
      .map((post) => post.text)
      .join("\n");
  const PR_URL = "https://github.com/acme/checkout-api/pull/412";

  async function viewAs(url: string, as: string): Promise<OncallView> {
    const response = await fetch(`${url}/api/oncall`, { headers: bearer(as) });
    return (await response.json()) as OncallView;
  }

  it("is served without a token, under a policy that runs its own script and no other", async () => {
    const { url } = await start();
    const response = await fetch(`${url}/oncall`);
    const html = await response.text();
    const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
    const hash = createHash("sha256").update(script).digest("base64");
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(response.status).toBe(200);
    expect(policy).toContain(`script-src 'sha256-${hash}';`);
    expect(policy).toContain("default-src 'none';");
    expect(policy).toContain("connect-src 'self';");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(script).toContain('"holdMs":2000');
    expect(() => new Script(script)).not.toThrow();
  });

  it("lets a paired phone accept the head its view shows, and names the phone on the merge", {
    timeout: 8000,
  }, async () => {
    const { url, ports } = await start(0, { WATCH_MS: "60000", WATCH_GRACE_MS: "1000" });
    await openToReady(url);
    const phone = await pairDevice(url, OWNER_SECRET, "Om's phone");
    const [ready] = (await viewAs(url, phone.token)).incidents;
    const accept = ready?.proposals[0]?.accept;
    if (!accept?.ok) throw new Error(`the view offers no fix: ${JSON.stringify(ready)}`);

    const client = await HudClient.connect(url, phone.token);
    client.send({
      type: "ACCEPT",
      incidentId: "INC-204",
      proposal: "fix",
      headSha: accept.headSha,
    });
    const undo = await client.waitForPhase("INC-204", "undo_window");
    expect(openOn(undo, "INC-204").stage).toMatchObject({ by: phone.device });
    expect((await viewAs(url, phone.token)).incidents[0]).toMatchObject({
      status: "Merging PR #412",
      undo: { deadline: expect.any(Number) },
      proposals: [],
    });
    await client.waitForPhase("INC-204", "watching", 6000);
    expect(ports.sourceControl.mergeNotes).toEqual([
      `Approved on OnCall HUD from Om's phone (device ${phone.device.deviceId}).`,
    ]);
    await vi.waitFor(() => expect(chatText(ports)).toContain("(PR #412) from Om's phone — merged"));
  });

  it("says in chat that a change typed on the phone was asked in writing", async () => {
    const { url, ports } = await start();
    const client = await openToReady(url);
    client.send({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also log a warning" });
    await vi.waitFor(() =>
      expect(chatText(ports)).toContain(
        '✏️ @om asked Claude in writing: "Also log a warning" — PR #412 updated',
      ),
    );
  });

  it("links the ready ping to the page and says so when no glasses are connected", async () => {
    const { url, ports } = await start(0, { SERVER_URL: "https://hud.example.ts.net:8787/" });
    await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
    await vi.waitFor(() =>
      expect(chatText(ports)).toContain(
        `ready -> Open OnCall HUD\nOn call: @om\nNo glasses are connected. Decide on your phone: https://hud.example.ts.net:8787/oncall#INC-204\n${PR_URL}`,
      ),
    );
  });

  it("offers the page beside the glasses while a paired device is connected", async () => {
    const { url, ports } = await start(0, { SERVER_URL: "https://hud.example.ts.net:8787" });
    await openToReady(url);
    await vi.waitFor(() =>
      expect(chatText(ports)).toContain(
        `ready -> Open OnCall HUD\nOn call: @om\nOr on your phone: https://hud.example.ts.net:8787/oncall#INC-204\n${PR_URL}`,
      ),
    );
  });

  it("leaves the ready ping as it was when the server does not know its own address", async () => {
    const { url, ports } = await start();
    await openToReady(url);
    await vi.waitFor(() =>
      expect(chatText(ports)).toContain(`ready -> Open OnCall HUD\nOn call: @om\n${PR_URL}`),
    );
  });
});

describe("server", () => {
  it("rejects unsigned and wrongly signed webhooks", async () => {
    const { url, ports, logged } = await start();
    const unsigned = await postWebhook(url, fixture);
    const wrong = await postWebhook(url, fixture, signSentryBody(fixture, "other-secret"));
    expect([unsigned.status, wrong.status]).toEqual([401, 401]);
    expect(await getActive(url)).toMatchObject({ type: "BOARD", incidents: [] });
    expect(ports.workshop.calls).toEqual([]);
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
    expect(await getActive(url)).toMatchObject({ type: "BOARD", incidents: [] });
    expect(ports.workshop.calls).toEqual([]);
    expect(logged).toEqual(["sentry webhook: installation"]);
  });

  it("streams the diagnosis until the fix is ready", async () => {
    const { url } = await start();
    const client = await openToReady(url);
    const steps = client.frames.flatMap((frame) => {
      if (frame.type !== "BOARD") return [];
      const stage = frame.incidents[0]?.stage;
      return stage?.phase === "diagnosing" ? [stage.steps.length] : [];
    });
    expect([...new Set(steps)]).toEqual([0, 1, 2, 3]);
    const ready = client.frames.at(-1);
    expect(openOn(ready, "INC-204")).toMatchObject({
      service: "checkout-api",
      issues: [{ issueId: "7867363950", url: "https://none-w04.sentry.io/issues/7867363950/" }],
      groupKey: expect.stringMatching(/^suspect\|checkout-api\|checkout-api@2\.14\.3\|/),
      stage: {
        phase: "ready",
        fix: { status: "tested", proposal: { pullRequest: { number: 412 } } },
      },
    });
    // The revert may finish between the two reads, so the answer is matched against any frame.
    const active = await activeAnyTime(url);
    await vi.waitFor(() => expect(client.frames).toContainEqual(active));
  });

  it("refuses ACCEPT while diagnosing with the reason, on the incident's card", async () => {
    const { url, ports } = await start(100);
    const client = await HudClient.connect(url);
    await postWebhook(url, fixture, signSentryBody(fixture, SECRET));
    await client.waitForPhase("INC-204", "diagnosing");
    client.send({
      type: "ACCEPT",
      incidentId: "INC-204",
      proposal: "fix",
      headSha: "a".repeat(40),
    });
    expect(await client.waitFor((frame) => frame.type === "ERROR")).toEqual({
      type: "ERROR",
      code: "illegal_command",
      message: "Nothing to accept yet",
      incidentId: "INC-204",
    });
    expect(ports.sourceControl.mergeCalls).toEqual([]);
  });

  it("answers bad frames, old commands and unknown incidents with an error to that client only", async () => {
    const { url } = await start();
    const client = await openToReady(url);
    const other = await HudClient.connect(url);

    client.send("not json");
    expect(await client.nextFrame()).toEqual({
      type: "ERROR",
      code: "bad_frame",
      message: "Frame is not JSON",
    });
    client.send({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    expect(await client.nextFrame()).toMatchObject({ type: "ERROR", code: "bad_frame" });
    client.send({ type: "REJECT", incidentId: "INC-999" });
    expect(await client.nextFrame()).toEqual({
      type: "ERROR",
      code: "unknown_incident",
      message: "That incident is no longer active.",
      incidentId: "INC-999",
    });
    client.send({ type: "SYNC" });
    expect(await client.nextFrame()).toEqual(await activeAnyTime(url));
    expect(other.frames).toHaveLength(1);
  });

  it("merges after accept, undo and a second accept, watches and resolves", {
    timeout: 8000,
  }, async () => {
    const { url, ports } = await start(0, { WATCH_MS: "600", WATCH_GRACE_MS: "100" });
    const client = await openToReady(url);

    client.send(acceptFrame(client, "INC-204"));
    await client.waitForPhase("INC-204", "undo_window");
    client.send({ type: "UNDO_ACCEPT", incidentId: "INC-204" });
    await client.waitFor(() => client.phasesOf("INC-204").slice(-2).join() === "undo_window,ready");
    client.send(acceptFrame(client, "INC-204"));
    const resolved = await client.waitForPhase("INC-204", "resolved", 6000);

    expect(client.phasesOf("INC-204").slice(-7)).toEqual([
      "ready",
      "undo_window",
      "ready",
      "undo_window",
      "merging",
      "watching",
      "resolved",
    ]);
    expect(resolved).toMatchObject({
      incidents: [],
      recent: [
        {
          incidentId: "INC-204",
          service: "checkout-api",
          stage: {
            phase: "resolved",
            merged: { kind: "fix", proposal: { pullRequest: { number: 412, status: "MERGED" } } },
          },
        },
      ],
    });
    expect(ports.sourceControl.mergeCalls).toHaveLength(1);
    expect(await getActive(url)).toMatchObject({
      incidents: [],
      recent: [{ incidentId: "INC-204" }],
    });
    writeArtifact({
      phases: client.phasesOf("INC-204"),
      slack: ports.chat.flatMap((chat) => chat.posts.map((post) => post.text)),
      mergeCalls: ports.sourceControl.mergeCalls,
      mergeNotes: ports.sourceControl.mergeNotes,
      active: await getActive(url),
    });
  });

  it("sends the whole board first to a client that joins mid-incident", async () => {
    const { url } = await start();
    await openToReady(url);
    const late = await HudClient.connect(url);
    expect(late.frames).toEqual([await activeAnyTime(url)]);
    expect(openOn(late.frames[0], "INC-204").stage.phase).toBe("ready");
  });

  it("fakes two different crashes and two alerts of one group from the demo trigger", async () => {
    const { url } = await start();
    const client = await HudClient.connect(url);
    const answers = [];
    for (const crash of [undefined, "inventory", "checkout-preview"]) {
      const response = await triggerCrash(url, crash);
      expect(response.status).toBe(202);
      answers.push(await response.json());
    }
    expect(answers).toEqual([
      { mode: "fake", crash: "checkout", incidentId: "INC-204", outcome: "opened" },
      { mode: "fake", crash: "inventory", incidentId: "INC-205", outcome: "opened" },
      { mode: "fake", crash: "checkout-preview", incidentId: "INC-204", outcome: "joined" },
    ]);
    await client.waitForPhase("INC-205", "ready");
    const board = await client.waitFor(
      (frame) =>
        frame.type === "BOARD" &&
        frame.incidents.some(
          (incident) => incident.incidentId === "INC-204" && incident.issues.length === 2,
        ),
    );
    expect(openOn(board, "INC-204").issues.map((issue) => issue.issueId)).toEqual([
      "7867363950",
      "7867363999",
    ]);
    expect((await triggerCrash(url, "elsewhere")).status).toBe(400);
  });

  it("crashes the demo app in a burst and leaves opening the incident to Sentry", async () => {
    const demo = await startDemoApp();
    const { url } = await start(0, {
      DEMO_APP_URL: demo.url,
      DEMO_CRASH_COUNT: "3",
      DEMO_CRASH_SPREAD_MS: "0",
    });
    const response = await triggerCrash(url);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ mode: "live", crash: "checkout", crashes: 3 });
    expect([...demo.requests].sort()).toEqual([
      "POST /carts",
      "POST /carts",
      "POST /carts",
      'POST /checkout {"cartId":"cart-1"}',
      'POST /checkout {"cartId":"cart-2"}',
      'POST /checkout {"cartId":"cart-3"}',
    ]);
    expect(await getActive(url)).toMatchObject({ type: "BOARD", incidents: [] });
    expect((await triggerCrash(url, "inventory")).status).toBe(400);
  });

  it("answers 502 when the demo app does not crash", async () => {
    const { url } = await start(0, {
      DEMO_APP_URL: "http://localhost:9",
      DEMO_CRASH_COUNT: "2",
      DEMO_CRASH_SPREAD_MS: "0",
    });
    const response = await triggerCrash(url);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      mode: "live",
      crash: "checkout",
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
      take: 7,
      sampleRate: 16000,
      pcmBase64,
    });

    it("takes 10.5 s of audio in one frame, answers with the transcript, and revises the PR once it is confirmed", async () => {
      const { url, ports } = await start();
      const client = await openToReady(url);
      client.send(voice(capped));
      expect(await client.waitFor((frame) => frame.type === "TRANSCRIPT")).toEqual({
        type: "TRANSCRIPT",
        incidentId: "INC-204",
        take: 7,
        transcript: "Also log a warning before returning 400",
      });
      expect(await getActive(url)).toMatchObject({
        incidents: [{ stage: { phase: "ready", fix: { status: "tested" } } }],
      });
      client.send({
        type: "TWEAK_TEXT",
        incidentId: "INC-204",
        instruction: "Also log a warning before returning 400",
        via: "voice",
      });
      const revising = await client.waitFor((frame) => {
        if (frame.type !== "BOARD") return false;
        const stage = frame.incidents[0]?.stage;
        return stage?.phase === "ready" && stage.fix?.status === "revising";
      });
      expect(openOn(revising, "INC-204").stage).toMatchObject({
        fix: { status: "revising", instruction: "Also log a warning before returning 400" },
      });
      expect(ports.transcriber.calls).toEqual([{ bytes: 336_000, sampleRate: 16000 }]);
      const revised = await client.waitFor((frame) => {
        if (frame.type !== "BOARD") return false;
        const stage = frame.incidents[0]?.stage;
        return (
          stage?.phase === "ready" &&
          stage.fix?.status === "tested" &&
          stage.fix.proposal.summary === "Log a warning before returning 400"
        );
      });
      const stage = openOn(revised, "INC-204").stage;
      if (stage.phase !== "ready" || !stage.fix) throw new Error("expected a ready fix");
      expect(stage.fix.proposal.pullRequest.detail?.lines.slice(0, 6)).toEqual([
        "src/checkout.ts +4 -1",
        "@@ line 82",
        "   const total = priceCart(cart);",
        "-  const first = cart.items[0].price;",
        "+  if (cart.items.length === 0) {",
        '+    console.warn("Also log a warning before returning 400");',
      ]);
      expect(stage.fix.proposal.appliedTweaks).toEqual([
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
        incidentId: "INC-204",
      });
      expect(await getActive(url)).toMatchObject({
        incidents: [{ stage: { phase: "ready", fix: { status: "tested" } } }],
      });
    });
  });
});
