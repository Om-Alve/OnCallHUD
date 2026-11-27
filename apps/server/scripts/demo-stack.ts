// The demo stack, shared by demo:up, demo:down and the control panel: the crash target, the server
// pointed at it, the tunnel, and for the panel the plugin's Vite server and the simulator.
//
// Each member runs in its own process group and writes its output to .data/demo-logs/<name>.log,
// so it outlives the process that started it and any of the three tools can read its log. The
// stack file .data/demo-up.json records which process started the stack and each member's
// process group, and stopping touches only those process ids.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bearer } from "@oncall-hud/protocol";
import { type TunnelState, tunnelState } from "../src/demo-control";
import { pairReplacing } from "../src/owner-client";

const SERVER_DIR = fileURLToPath(new URL("../", import.meta.url));
const PLUGIN_DIR = fileURLToPath(new URL("../../plugin/", import.meta.url));
const APP_DIR = fileURLToPath(new URL("../../../demo/checkout-api/", import.meta.url));
const TSX = join(SERVER_DIR, "node_modules/.bin/tsx");
const STOP_GRACE_MS = 5_000;
const OWNER_STOP_MS = 20_000;
export const STARTUP_TIMEOUT_MS = 60_000;
export const TUNNEL_TIMEOUT_MS = 90_000;

export type MemberName = "app" | "server" | "tunnel" | "plugin" | "simulator";
export type OwnerKind = "demo:up" | "demo:control";

export interface StackFile {
  /** The process that started the stack. demo:up stops the stack when it gets SIGTERM. */
  owner: { pid: number; by: OwnerKind };
  /** Process group leaders, one per member. */
  members: { name: MemberName; pid: number }[];
}

export interface StackConfig {
  serverPort: number;
  appPort: number;
  pluginPort: number;
  /** Passed to the app, server and tunnel; the plugin and simulator get only PATH and HOME. */
  env: NodeJS.ProcessEnv;
  stackFile: string;
  logDir: string;
}

export function stackConfig(env: NodeJS.ProcessEnv = process.env): StackConfig {
  const stackFile =
    env.DEMO_UP_PID_FILE ?? fileURLToPath(new URL("../../../.data/demo-up.json", import.meta.url));
  return {
    serverPort: Number(env.PORT ?? "8787"),
    appPort: Number(env.DEMO_APP_PORT ?? "8781"),
    pluginPort: Number(env.DEMO_PLUGIN_PORT ?? "5193"),
    env,
    stackFile,
    logDir: join(dirname(stackFile), "demo-logs"),
  };
}

interface MemberSpec {
  label: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  port?: number;
}

const localOnly = (env: NodeJS.ProcessEnv) => ({ PATH: env.PATH, HOME: env.HOME });

export const serverUrl = (cfg: StackConfig) => `http://localhost:${cfg.serverPort}`;
export const appUrl = (cfg: StackConfig) => `http://localhost:${cfg.appPort}`;
export const pluginUrl = (cfg: StackConfig) => `http://127.0.0.1:${cfg.pluginPort}/`;
let stackToken: { name: string; token: string } | undefined;

/**
 * The header the server's /api routes require. Each tool pairs itself as a device named after it
 * (`demo:up`, `demo:control`) with OWNER_SECRET, revoking the device an earlier run of the same tool
 * paired, and keeps the token in memory only.
 */
export async function serverAuth(
  cfg: StackConfig,
  name: string,
): Promise<{ Authorization: string }> {
  if (stackToken?.name !== name) {
    const paired = await pairReplacing(serverUrl(cfg), cfg.env.OWNER_SECRET ?? "", name);
    stackToken = { name, token: paired.token };
  }
  return bearer(stackToken.token);
}

/** Drops the remembered token, after the server refused it. */
export function forgetServerAuth(): void {
  stackToken = undefined;
}

export function memberSpec(cfg: StackConfig, name: MemberName): MemberSpec {
  switch (name) {
    case "app":
      return {
        label: "checkout-api demo app",
        command: TSX,
        args: ["scripts/demo-app.ts"],
        cwd: SERVER_DIR,
        env: { ...cfg.env, DEMO_APP_PORT: String(cfg.appPort) },
        port: cfg.appPort,
      };
    case "server":
      return {
        label: "OnCall HUD server",
        command: TSX,
        args: ["src/main.ts"],
        cwd: SERVER_DIR,
        env: { ...cfg.env, PORT: String(cfg.serverPort), DEMO_APP_URL: appUrl(cfg) },
        port: cfg.serverPort,
      };
    case "tunnel":
      return {
        label: "cloudflared tunnel → Sentry webhook",
        command: TSX,
        args: ["scripts/demo-tunnel.ts"],
        cwd: SERVER_DIR,
        env: { ...cfg.env, PORT: String(cfg.serverPort) },
      };
    case "plugin":
      return {
        label: "glasses plugin (Vite)",
        command: join(PLUGIN_DIR, "node_modules/.bin/vite"),
        args: ["--port", String(cfg.pluginPort), "--strictPort"],
        cwd: PLUGIN_DIR,
        env: {
          ...localOnly(cfg.env),
          VITE_SERVER_URL: `http://127.0.0.1:${cfg.serverPort}`,
        },
        port: cfg.pluginPort,
      };
    case "simulator":
      return {
        label: "Even Hub simulator",
        command: join(PLUGIN_DIR, "node_modules/.bin/evenhub-simulator"),
        args: [pluginUrl(cfg)],
        cwd: PLUGIN_DIR,
        env: localOnly(cfg.env),
      };
  }
}

export const MEMBER_NAMES: MemberName[] = ["app", "server", "tunnel", "plugin", "simulator"];

export const logPath = (cfg: StackConfig, name: MemberName | "reset") =>
  join(cfg.logDir, `${name}.log`);

// ---- the stack file ----

export function readStack(cfg: StackConfig): StackFile | null {
  try {
    const parsed = JSON.parse(readFileSync(cfg.stackFile, "utf8")) as Partial<StackFile>;
    if (!parsed.owner || !Array.isArray(parsed.members)) return null;
    return parsed as StackFile;
  } catch {
    return null;
  }
}

function writeStack(cfg: StackConfig, stack: StackFile): void {
  mkdirSync(dirname(cfg.stackFile), { recursive: true });
  writeFileSync(cfg.stackFile, `${JSON.stringify(stack)}\n`);
}

function recordMember(cfg: StackConfig, owner: OwnerKind, name: MemberName, pid: number): void {
  const stack = readStack(cfg) ?? { owner: { pid: process.pid, by: owner }, members: [] };
  stack.members = [...stack.members.filter((m) => m.name !== name), { name, pid }];
  writeStack(cfg, stack);
}

// ---- processes ----

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function commandOf(pid: number): string | undefined {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

/** A recorded pid that now runs something the stack never starts was reused; leave it alone. */
function ours(pid: number): boolean {
  if (!alive(pid)) return groupAlive(pid);
  return /tsx|node|cloudflared|vite|evenhub/.test(commandOf(pid) ?? "");
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

async function waitUntil(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

async function stopGroup(pid: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): Promise<void> {
  if (pid <= 0 || !ours(pid)) return;
  signalGroup(pid, signal);
  if (!(await waitUntil(() => !groupAlive(pid), STOP_GRACE_MS))) {
    signalGroup(pid, "SIGKILL");
    await waitUntil(() => !groupAlive(pid), STOP_GRACE_MS);
  }
}

export interface Started {
  name: MemberName;
  child: ChildProcess;
  exited: Promise<void>;
}

/** Starts one member in its own process group, its output going to its log file. */
export function startMember(cfg: StackConfig, owner: OwnerKind, name: MemberName): Started {
  const spec = memberSpec(cfg, name);
  mkdirSync(cfg.logDir, { recursive: true });
  const log = openSync(logPath(cfg, name), "w");
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    detached: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  child.unref();
  const exited = new Promise<void>((resolve) => {
    child.on("exit", () => resolve());
    child.on("error", (error) => {
      writeFileSync(logPath(cfg, name), `could not start: ${error.message}\n`, { flag: "a" });
      resolve();
    });
  });
  if (child.pid !== undefined) recordMember(cfg, owner, name, child.pid);
  return { name, child, exited };
}

/** Whether a member's exit was not asked for: the stack file still lists that process. */
export function exitedOnItsOwn(cfg: StackConfig, started: Started): boolean {
  const recorded = readStack(cfg)?.members.find((m) => m.name === started.name);
  return recorded !== undefined && recorded.pid === started.child.pid;
}

/** Stops one member and forgets it, whoever started it. SIGKILL stops it the way a crash would. */
export async function stopMember(
  cfg: StackConfig,
  name: MemberName,
  signal: "SIGTERM" | "SIGKILL" = "SIGTERM",
): Promise<void> {
  const stack = readStack(cfg);
  const member = stack?.members.find((m) => m.name === name);
  if (!stack || !member) return;
  // Forgotten first, so demo:up does not take the exit for a crash.
  writeStack(cfg, { ...stack, members: stack.members.filter((m) => m !== member) });
  await stopGroup(member.pid, signal);
}

/**
 * Stops the whole stack. A demo:up that started it is asked to stop it itself, so its terminal
 * says so and it exits; then every member still recorded is stopped. A control panel that
 * started it keeps running and shows the stack as stopped.
 */
export async function stopStack(
  cfg: StackConfig,
  say: (line: string) => void = () => {},
): Promise<boolean> {
  const stack = readStack(cfg);
  if (!stack) return false;
  const { owner } = stack;
  if (owner.pid !== process.pid && alive(owner.pid) && commandOf(owner.pid)?.includes("demo-up")) {
    say(`Asking demo:up (pid ${owner.pid}) to stop its stack.`);
    process.kill(owner.pid, "SIGTERM");
    await waitUntil(() => !alive(owner.pid), OWNER_STOP_MS);
  }
  const members = readStack(cfg)?.members ?? stack.members;
  for (const member of members) {
    if (member.pid <= 0 || !groupAlive(member.pid)) continue;
    say(`Stopping ${member.name} (process group ${member.pid}).`);
  }
  if (readStack(cfg)) writeStack(cfg, { ...stack, members: [] });
  await Promise.all(members.map((member) => stopGroup(member.pid)));
  rmSync(cfg.stackFile, { force: true });
  return true;
}

/** The recorded stack when any of it still runs; a stale file is removed. */
export function runningStack(cfg: StackConfig): StackFile | null {
  const stack = readStack(cfg);
  if (!stack) return null;
  if (stack.members.some((m) => m.pid > 0 && groupAlive(m.pid)) || alive(stack.owner.pid)) {
    return stack;
  }
  rmSync(cfg.stackFile, { force: true });
  return null;
}

// ---- health ----

export function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "localhost" });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export async function healthy(
  url: string,
  timeoutMs = 3000,
  headers: Record<string, string> = {},
): Promise<boolean> {
  try {
    return (await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })).ok;
  } catch {
    return false;
  }
}

/** The last `max` lines of a log file, reading at most its last 64 KB. */
export function tailFile(path: string, max: number): string[] {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return [];
  }
  try {
    const size = statSync(path).size;
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return lines.slice(-max);
  } finally {
    closeSync(fd);
  }
}

export function tunnelOf(cfg: StackConfig): TunnelState {
  return tunnelState(tailFile(logPath(cfg, "tunnel"), 200));
}

/** The server's "adapters: …" line from its log. */
export function adaptersOf(cfg: StackConfig): string {
  const line = tailFile(logPath(cfg, "server"), 200).find((l) => l.startsWith("adapters: "));
  return line?.slice("adapters: ".length) ?? "";
}

export type MemberState = "running" | "starting" | "stopped" | "external";

export interface MemberStatus {
  name: MemberName;
  label: string;
  port: number | null;
  pid: number | null;
  state: MemberState;
  log: string[];
}

export interface StackStatus {
  owner: (StackFile["owner"] & { alive: boolean }) | null;
  members: MemberStatus[];
  tunnel: TunnelState;
}

async function memberState(cfg: StackConfig, name: MemberName): Promise<MemberState> {
  switch (name) {
    case "app":
      return (await healthy(`${appUrl(cfg)}/healthz`, 1000)) ? "running" : "starting";
    case "server":
      return (await healthy(`${serverUrl(cfg)}/healthz`, 1000)) ? "running" : "starting";
    case "tunnel":
      return tunnelOf(cfg).webhookSet ? "running" : "starting";
    case "plugin":
      return (await portOpen(cfg.pluginPort)) ? "running" : "starting";
    case "simulator":
      return "running";
  }
}

export async function stackStatus(cfg: StackConfig, logLines = 60): Promise<StackStatus> {
  const stack = runningStack(cfg);
  const members = await Promise.all(
    MEMBER_NAMES.map(async (name): Promise<MemberStatus> => {
      const spec = memberSpec(cfg, name);
      const recorded = stack?.members.find((m) => m.name === name);
      const running = recorded !== undefined && groupAlive(recorded.pid);
      let state: MemberState = running ? await memberState(cfg, name) : "stopped";
      if (!running && spec.port !== undefined && (await portOpen(spec.port))) state = "external";
      return {
        name,
        label: spec.label,
        port: spec.port ?? null,
        pid: running ? (recorded?.pid ?? null) : null,
        state,
        log: tailFile(logPath(cfg, name), logLines),
      };
    }),
  );
  return {
    owner: stack ? { ...stack.owner, alive: alive(stack.owner.pid) } : null,
    members,
    tunnel: stack?.members.some((m) => m.name === "tunnel")
      ? tunnelOf(cfg)
      : { url: null, webhookSet: false },
  };
}

// ---- starting the stack ----

export async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline)
      throw new Error(`${what} is not healthy after ${timeoutMs / 1000} s.`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Installs demo/checkout-api's dependencies when they are missing. */
export async function installDemoApp(say: (line: string) => void): Promise<void> {
  if (existsSync(join(APP_DIR, "node_modules"))) return;
  say("Installing demo/checkout-api dependencies (npm ci).");
  const install = spawn("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: APP_DIR,
    env: localOnly(process.env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [install.stdout, install.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line) say(`[npm] ${line}`);
    });
  }
  const code = await new Promise<number | null>((resolve) => {
    install.on("exit", (exitCode) => resolve(exitCode));
    install.on("error", () => resolve(1));
  });
  if (code !== 0) throw new Error(`npm ci failed with exit code ${code}.`);
}

export interface StartOptions {
  owner: OwnerKind;
  tunnel: boolean;
  say?: (line: string) => void;
  /** Called with each member as it starts, so demo:up can follow it. */
  onStart?: (started: Started) => void;
}

/**
 * Starts the demo app and the server, then the tunnel, waiting for each to be healthy. Refuses
 * when a stack is already running or a port is taken. On failure it stops what it started.
 */
export async function startStack(cfg: StackConfig, options: StartOptions): Promise<void> {
  if (!cfg.env.OWNER_SECRET) {
    throw new Error(
      "OWNER_SECRET is not set in oncall-hud/.env. Generate it with `openssl rand -hex 32`; the server needs it to pair the glasses.",
    );
  }
  const say = options.say ?? (() => {});
  const existing = runningStack(cfg);
  if (existing) {
    throw new Error(
      `A demo stack started by ${existing.owner.by} (pid ${existing.owner.pid}) is running. Stop it with \`pnpm demo:down\` first.`,
    );
  }
  for (const [name, port, variable] of [
    ["server", cfg.serverPort, "PORT"],
    ["demo app", cfg.appPort, "DEMO_APP_PORT"],
  ] as const) {
    if (await portOpen(port))
      throw new Error(`Port ${port} for the ${name} is taken. Free it or set ${variable}.`);
  }
  await installDemoApp(say);
  const start = (name: MemberName) => {
    const started = startMember(cfg, options.owner, name);
    options.onStart?.(started);
  };
  try {
    start("app");
    start("server");
    await waitFor("The demo app", () => healthy(`${appUrl(cfg)}/healthz`), STARTUP_TIMEOUT_MS);
    await waitFor("The server", () => healthy(`${serverUrl(cfg)}/healthz`), STARTUP_TIMEOUT_MS);
    // An /api route with a device the stack pairs for itself, so a server that refuses the
    // stack's OWNER_SECRET fails here.
    if (
      !(await healthy(
        `${serverUrl(cfg)}/api/incidents/active`,
        3000,
        await serverAuth(cfg, options.owner),
      ))
    ) {
      throw new Error("The server refused the device the stack paired for itself.");
    }
    if (options.tunnel) {
      start("tunnel");
      await waitFor(
        "The server through the tunnel",
        async () => {
          const { url } = tunnelOf(cfg);
          return url !== null && (await healthy(`${url}/healthz`));
        },
        TUNNEL_TIMEOUT_MS,
      );
    }
  } catch (error) {
    await stopStack(cfg, say);
    throw error;
  }
}

/** Calls `onLine` with each line appended to a log file, also after the file is rewritten. */
export function followLog(path: string, onLine: (line: string) => void): () => void {
  let offset = 0;
  let partial = "";
  const read = () => {
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return;
    }
    if (size < offset) {
      offset = 0;
      partial = "";
    }
    if (size === offset) return;
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(size - offset);
      readSync(fd, buffer, 0, buffer.length, offset);
      offset = size;
      const lines = (partial + buffer.toString("utf8")).split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    } finally {
      closeSync(fd);
    }
  };
  const timer = setInterval(read, 200);
  return () => {
    clearInterval(timer);
    read();
    if (partial) onLine(partial);
  };
}
