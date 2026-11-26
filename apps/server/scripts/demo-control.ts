// A local control panel for the live demo on http://127.0.0.1:8790: starts and stops the demo
// stack (server, demo app, tunnel, plugin dev server, simulator), fires the crash, resets the demo
// repo and Sentry, and shows each process, the open incident and the crash's timeline.
// Each child reads oncall-hud/.env itself; this process loads none of it.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { resolve } from "node:path";
import { CrashTimeline, LogTail, tunnelState } from "../src/demo-control";
import { PAGE } from "./demo-control-page";

const ROOT = resolve(import.meta.dirname, "../../..");
const PLUGIN = resolve(ROOT, "apps/plugin");
const CONTROL_PORT = Number(process.env.DEMO_CONTROL_PORT ?? 8790);
const SERVER_PORT = Number(process.env.PORT ?? 8793);
const APP_PORT = Number(process.env.DEMO_APP_PORT ?? 8781);
const PLUGIN_PORT = Number(process.env.DEMO_PLUGIN_PORT ?? 5193);
const SERVER = `http://127.0.0.1:${SERVER_PORT}`;
const PLUGIN_URL = `http://127.0.0.1:${PLUGIN_PORT}/`;
const STOP_GRACE_MS = 5_000;
const POLL_MS = 1_000;

type Name = "app" | "server" | "tunnel" | "plugin" | "simulator";

interface Spec {
  name: Name;
  label: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  port?: number;
}

const SPECS: Spec[] = [
  {
    name: "app",
    label: "checkout-api demo app",
    cwd: ROOT,
    command: "pnpm",
    args: ["--filter", "@oncall-hud/server", "demo:app"],
    env: { DEMO_APP_PORT: String(APP_PORT) },
    port: APP_PORT,
  },
  {
    name: "server",
    label: "OnCall HUD server",
    cwd: ROOT,
    command: "pnpm",
    args: ["--filter", "@oncall-hud/server", "start"],
    env: { PORT: String(SERVER_PORT), DEMO_APP_URL: `http://127.0.0.1:${APP_PORT}` },
    port: SERVER_PORT,
  },
  {
    name: "tunnel",
    label: "cloudflared tunnel → Sentry webhook",
    cwd: ROOT,
    command: "pnpm",
    args: ["--filter", "@oncall-hud/server", "demo:tunnel"],
    env: { PORT: String(SERVER_PORT) },
  },
  {
    name: "plugin",
    label: "glasses plugin (Vite)",
    cwd: PLUGIN,
    command: "./node_modules/.bin/vite",
    args: ["--port", String(PLUGIN_PORT), "--strictPort"],
    env: { VITE_SERVER_URL: SERVER },
    port: PLUGIN_PORT,
  },
  {
    name: "simulator",
    label: "Even Hub simulator",
    cwd: PLUGIN,
    command: "./node_modules/.bin/evenhub-simulator",
    args: [PLUGIN_URL],
    env: {},
  },
];

interface Managed {
  spec: Spec;
  child: ChildProcess | null;
  log: LogTail;
  note: string | null;
}

const managed = new Map<Name, Managed>(
  SPECS.map((spec) => [spec.name, { spec, child: null, log: new LogTail(), note: null }]),
);
const resetLog = new LogTail();
const timeline = new CrashTimeline();
let busy: string | null = null;
let lastAction: { action: string; ok: boolean; message: string; at: number } | null = null;
let serverHealthy = false;
let snapshot: unknown = null;

function proc(name: Name): Managed {
  const entry = managed.get(name);
  if (!entry) throw new Error(`unknown process ${name}`);
  return entry;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host: "localhost" });
    const finish = (open: boolean) => {
      socket.destroy();
      done(open);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function start(name: Name): Promise<void> {
  const entry = proc(name);
  if (entry.child) return;
  const { spec } = entry;
  if (spec.port !== undefined && (await portOpen(spec.port))) {
    entry.note = `port ${spec.port} is already in use by another process; not started`;
    entry.log.push(`[control] ${entry.note}\n`);
    return;
  }
  entry.note = null;
  entry.log.push(`[control] starting: ${spec.command} ${spec.args.join(" ")}\n`);
  // Its own process group, so stopping it also stops what pnpm and the scripts spawn.
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  entry.child = child;
  child.stdout?.on("data", (chunk: Buffer) => entry.log.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => entry.log.push(chunk.toString()));
  child.on("error", (error) => entry.log.push(`[control] could not start: ${error.message}\n`));
  child.on("exit", (code, signal) => {
    entry.log.push(`[control] exited (${code ?? signal})\n`);
    if (entry.child === child) entry.child = null;
  });
}

async function stop(name: Name): Promise<void> {
  const entry = proc(name);
  const child = entry.child;
  if (!child || child.pid === undefined) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-(child.pid as number), sig);
    } catch {
      // The group is already gone.
    }
  };
  signal("SIGTERM");
  const timer = setTimeout(() => signal("SIGKILL"), STOP_GRACE_MS);
  await exited;
  clearTimeout(timer);
  entry.child = null;
}

async function waitFor(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((done) => setTimeout(done, 300));
  }
  return false;
}

async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`${SERVER}/healthz`, { signal: AbortSignal.timeout(1_000) })).ok;
  } catch {
    return false;
  }
}

async function startStack(withSimulator: boolean): Promise<string> {
  await start("app");
  await start("server");
  if (!(await waitFor(healthy, 30_000))) throw new Error("the server did not come up in 30 s");
  await start("tunnel");
  await start("plugin");
  const tunnelReady = await waitFor(
    () => tunnelState(proc("tunnel").log.lines()).webhookSet,
    45_000,
  );
  if (withSimulator) {
    await waitFor(() => portOpen(PLUGIN_PORT), 15_000);
    await start("simulator");
  }
  return tunnelReady
    ? "Demo is up; Sentry sends to the new tunnel."
    : "Demo is up, but the tunnel has not pointed Sentry at itself yet; see its log.";
}

async function stopStack(): Promise<string> {
  for (const name of ["simulator", "plugin", "tunnel", "server", "app"] as const) await stop(name);
  timeline.clear();
  return "Everything the panel started is stopped.";
}

function runReset(): Promise<number> {
  resetLog.push(`[control] ${new Date().toLocaleTimeString()} pnpm demo:reset\n`);
  const child = spawn("pnpm", ["--filter", "@oncall-hud/server", "demo:reset"], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk: Buffer) => resetLog.push(chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => resetLog.push(chunk.toString()));
  return new Promise((done) => {
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", () => done(1));
  });
}

async function resetDemo(): Promise<string> {
  // The server keeps the open incident in memory, so it restarts around the reset.
  const restart = proc("server").child !== null;
  if (restart) await stop("server");
  const code = await runReset();
  timeline.clear();
  if (restart) {
    await start("server");
    if (!(await waitFor(healthy, 30_000))) throw new Error("the server did not come back in 30 s");
  }
  if (code !== 0) throw new Error(`demo:reset failed (exit ${code}); see the reset log`);
  return restart
    ? "Repo back at the buggy release, PRs closed, Sentry issue resolved, server restarted."
    : "Repo back at the buggy release, PRs closed, Sentry issue resolved.";
}

async function triggerCrash(): Promise<string> {
  if (!(await healthy())) throw new Error("the server is not running; start the demo first");
  timeline.trigger(Date.now());
  const response = await fetch(`${SERVER}/api/demo/trigger-crash`, { method: "POST" });
  const body = (await response.json()) as { crashes?: number; error?: string };
  if (!response.ok) throw new Error(body.error ?? `the server answered ${response.status}`);
  return `${body.crashes} crashing checkouts sent; Sentry's alert usually arrives in 15–25 s.`;
}

async function poll(): Promise<void> {
  serverHealthy = await healthy();
  if (!serverHealthy) {
    snapshot = null;
    return;
  }
  try {
    const response = await fetch(`${SERVER}/api/incidents/active`, {
      signal: AbortSignal.timeout(1_000),
    });
    snapshot = await response.json();
    const incident = (snapshot as { incident?: { incidentId: string; phase: string } }).incident;
    timeline.observe(incident ?? null, Date.now());
  } catch {
    snapshot = null;
  }
}

async function status() {
  const processes = await Promise.all(
    SPECS.map(async (spec) => {
      const entry = proc(spec.name);
      let state = entry.child ? "running" : "stopped";
      if (spec.name === "server" && entry.child) state = serverHealthy ? "running" : "starting";
      if (spec.name === "tunnel" && entry.child) {
        state = tunnelState(entry.log.lines()).webhookSet ? "running" : "starting";
      }
      if (!entry.child && spec.port !== undefined && (await portOpen(spec.port))) {
        state = "external";
      }
      return {
        name: spec.name,
        label: spec.label,
        port: spec.port ?? null,
        state,
        note: entry.note,
        log: entry.log.lines().slice(-60),
      };
    }),
  );
  return {
    busy,
    lastAction,
    processes,
    tunnel: tunnelState(proc("tunnel").log.lines()),
    snapshot,
    timeline: timeline.snapshot(),
    resetLog: resetLog.lines().slice(-30),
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
  start: (body) => startStack(body.simulator !== false),
  stop: () => stopStack(),
  reset: () => resetDemo(),
  trigger: () => triggerCrash(),
  simulator: async () => {
    await start("simulator");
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
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${CONTROL_PORT}`);
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(PAGE);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/status") {
    json(res, 200, await status());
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
  console.log("Stopping everything the panel started…");
  await stopStack();
  http.close();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown());

http.listen(CONTROL_PORT, "127.0.0.1", () => {
  console.log(`Demo control panel: http://127.0.0.1:${CONTROL_PORT}`);
  console.log("Ctrl-C stops the panel and everything it started.");
});
