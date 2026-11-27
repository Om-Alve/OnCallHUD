// A local control panel for the live demo on http://127.0.0.1:8790: starts and stops the demo
// stack (server, demo app, tunnel, plugin dev server, simulator), fires the crash, resets the demo
// repo and Sentry, and shows each process, the open incident and the crash's timeline. The stack
// runs under pm2 through scripts/demo-stack.ts, so the panel shows and stops a stack demo:up
// started, and demo:down stops one the panel started.
import { execFile, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type BoardPhases, CrashTimeline } from "../src/demo-control";
import { DEFAULT_STATE_FILE, FileStateStore } from "../src/state";
import { PAGE } from "./demo-control-page";
import {
  forgetServerAuth,
  logFile,
  type MemberName,
  ports,
  restartMember,
  serverAuth,
  serverUrl,
  stackStatus,
  startMember,
  startStack,
  stopMember,
  stopStack,
} from "./demo-stack";

const CONTROL_PORT = Number(process.env.DEMO_CONTROL_PORT ?? 8790);
const POLL_MS = 1_000;
const PORTS: Partial<Record<MemberName, number>> = ports;
const LOG_TABS = ["app", "server", "tunnel", "plugin", "simulator", "reset"] as const;

const timeline = new CrashTimeline();
let busy: string | null = null;
let lastAction: { action: string; ok: boolean; message: string; at: number } | null = null;
/** The server's last BOARD, as /api/incidents/active answered it. */
let snapshot: BoardPhases | null = null;

const stateOf = async (name: MemberName) =>
  (await stackStatus()).members.find((member) => member.name === name)?.state;

/** Starts a member that is not running, owned by whoever owns the running stack. */
async function startIfStopped(name: MemberName): Promise<void> {
  const { owner, members } = await stackStatus();
  if (members.find((member) => member.name === name)?.state !== "stopped") return;
  await startMember(name, owner ?? "demo:control");
}

async function startDemo(body: Record<string, unknown>): Promise<string> {
  const { owner } = await stackStatus();
  const tunnel = body.tunnel !== false;
  if (!owner) await startStack({ owner: "demo:control", tunnel });
  if (body.plugin !== false || body.simulator !== false) await startIfStopped("plugin");
  if (body.simulator !== false) await startIfStopped("simulator");
  const already = owner ? `The stack ${owner} started was already running. ` : "";
  if (!tunnel) return `${already}Demo is up without a tunnel.`;
  return (await stateOf("tunnel")) === "running"
    ? `${already}Demo is up; Sentry sends to the tunnel.`
    : `${already}Demo is up, but the tunnel has not pointed Sentry at itself yet; see its log.`;
}

async function stopDemo(): Promise<string> {
  await stopStack();
  timeline.clear();
  return "The demo stack is stopped.";
}

function runReset(): Promise<number> {
  mkdirSync(dirname(logFile("reset")), { recursive: true });
  const log = openSync(logFile("reset"), "w");
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/demo-reset.ts"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: process.env,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  return new Promise((done) => {
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", () => done(1));
  });
}

async function resetDemo(): Promise<string> {
  // An open incident would count the next crash as a repeat of its issue, and the server keeps
  // open incidents across restarts in its state file, so with one open the server stops, the
  // file forgets its open incidents (the counter and recent ones stay), and it starts again.
  const open = (snapshot?.incidents.length ?? 0) > 0 && (await stateOf("server")) === "running";
  if (open) {
    await stopMember("server");
    const store = new FileStateStore(
      process.env.STATE_FILE?.trim() || DEFAULT_STATE_FILE,
      () => {},
    );
    store.save({ ...store.load(), incidents: [], alerts: [] });
  }
  const code = await runReset();
  timeline.clear();
  if (open) await restartMember("server");
  if (code !== 0) throw new Error(`demo:reset failed (exit ${code}); see the reset log`);
  return open
    ? "Repo back at the buggy release, PRs closed, Sentry issue resolved, server restarted without its open incidents."
    : "Repo back at the buggy release, PRs closed, Sentry issue resolved.";
}

/** Calls the server's /api as the panel's own paired device. */
async function callServer(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = await serverAuth("demo:control");
  const response = await fetch(`${serverUrl}${path}`, { ...init, headers });
  if (response.status === 401) forgetServerAuth();
  return response;
}

async function triggerCrash(): Promise<string> {
  if ((await stateOf("server")) !== "running")
    throw new Error("the server is not running; start the demo first");
  timeline.trigger(Date.now(), snapshot);
  const response = await callServer("/api/demo/trigger-crash", { method: "POST" });
  const body = (await response.json()) as {
    mode?: string;
    crashes?: number;
    error?: string;
    incidentId?: string;
    outcome?: string;
  };
  if (!response.ok) throw new Error(body.error ?? `the server answered ${response.status}`);
  if (body.mode === "fake") {
    return `The server has no demo app configured; the fake alert ${body.outcome} ${body.incidentId}.`;
  }
  return `${body.crashes} crashing checkouts sent; Sentry's alert usually arrives in 16–25 s.`;
}

async function poll(): Promise<void> {
  try {
    const response = await callServer("/api/incidents/active", {
      signal: AbortSignal.timeout(1_000),
    });
    snapshot = response.ok ? ((await response.json()) as BoardPhases) : null;
    timeline.observe(snapshot, Date.now());
  } catch {
    snapshot = null;
  }
}

/** The last 60 lines of a log tab's file; nothing for an unknown tab or a missing file. */
async function logTail(tab: string | null): Promise<string[]> {
  const known = LOG_TABS.find((name) => name === tab);
  if (!known) return [];
  const tail = promisify(execFile)("tail", ["-n", "60", logFile(known)]);
  return (await tail.catch(() => ({ stdout: "" }))).stdout.split("\n").slice(0, -1);
}

async function status(logTab: string | null) {
  const stack = await stackStatus();
  const tunnel = stack.members.find((member) => member.name === "tunnel");
  return {
    busy,
    lastAction,
    owner: stack.owner,
    processes: stack.members.map(({ name, state }) => ({ name, port: PORTS[name] ?? null, state })),
    tunnel: { url: stack.tunnelUrl, webhookSet: tunnel?.state === "running" },
    snapshot,
    timeline: timeline.snapshot(),
    log: await logTail(logTab),
    now: Date.now(),
  };
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    return raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return {};
  }
}

const ACTIONS: Record<string, (body: Record<string, unknown>) => Promise<string>> = {
  start: startDemo,
  stop: stopDemo,
  reset: resetDemo,
  trigger: triggerCrash,
  simulator: async () => {
    await startIfStopped("simulator");
    return "Simulator opened.";
  },
};

// Long actions run in the background; the page follows them through /api/status.
function runAction(action: string, body: Record<string, unknown>): string | null {
  const handler = ACTIONS[action];
  if (!handler) return `unknown action ${action}`;
  if (busy) return `busy: ${busy}`;
  busy = action;
  handler(body)
    .then((message) => {
      lastAction = { action, ok: true, message, at: Date.now() };
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      lastAction = { action, ok: false, message, at: Date.now() };
    })
    .finally(() => {
      busy = null;
    });
  return null;
}

const http = createServer(async (req, res) => {
  // Bound to 127.0.0.1; a Host header naming anything else is a DNS-rebinding attempt.
  if (
    req.headers.host !== `127.0.0.1:${CONTROL_PORT}` &&
    req.headers.host !== `localhost:${CONTROL_PORT}`
  ) {
    json(res, 403, { error: "the control panel answers only on 127.0.0.1" });
    return;
  }
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${CONTROL_PORT}`);
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(PAGE);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/status") {
    // pm2 fails a call when its daemon goes while the call is under way.
    await status(url.searchParams.get("log")).then(
      (body) => json(res, 200, body),
      (error) => json(res, 500, { error: String(error) }),
    );
    return;
  }
  const action = /^\/api\/(\w+)$/.exec(url.pathname)?.[1];
  if (req.method === "POST" && action) {
    // A custom header needs a CORS preflight this server never answers, so other sites can't post.
    if (req.headers["x-demo-control"] !== "1") {
      json(res, 403, { error: "missing X-Demo-Control header" });
      return;
    }
    const refused = runAction(action, await readJson(req));
    json(res, refused ? 409 : 202, refused ? { error: refused } : { started: action });
    return;
  }
  json(res, 404, { error: "not found" });
});

const poller = setInterval(() => void poll(), POLL_MS);
let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  clearInterval(poller);
  // A stack demo:up started belongs to its terminal; any other stops with the panel.
  if ((await stackStatus()).owner !== "demo:up" && (await stopStack())) {
    console.log("Stopped the demo stack.");
  }
  http.close();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown());

http.listen(CONTROL_PORT, "127.0.0.1", () => {
  console.log(`Demo control panel: http://127.0.0.1:${CONTROL_PORT}`);
  console.log("Ctrl-C stops the panel, and the demo stack unless demo:up started it.");
});
