// The demo stack, shared by demo:up, demo:down, demo:restart-server and the control panel: the
// two crash targets, the server pointed at them, the tunnel, and for the panel the plugin's Vite server
// and the simulator.
//
// pm2 runs them from ecosystem.config.cjs, in a daemon of its own under .data/pm2. So a member
// outlives the tool that started it, each tool sees and stops what another started, and stopping
// the stack is stopping that daemon. Each member's output is in .data/demo-logs/<name>.log.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bearer } from "@oncall-hud/protocol";
import pm2 from "pm2";
import { pairReplacing } from "../src/owner-client";

export type MemberName = "app" | "server" | "tunnel" | "plugin" | "simulator";
/** The tool that started the stack, kept as the pm2 namespace of its members. */
export type Owner = "demo:up" | "demo:control";
type MemberState = "running" | "starting" | "stopped";

const CONFIG = fileURLToPath(new URL("../ecosystem.config.cjs", import.meta.url));
const DEMO_APPS = ["checkout-api", "inventory-api"] as const;
const config = createRequire(import.meta.url)(CONFIG) as {
  home: string;
  logs: string;
  ports: { server: number; app: number; inventory: number; plugin: number };
  apps: { name: MemberName }[];
};

export const ports = config.ports;
export const serverUrl = `http://localhost:${ports.server}`;
export const appUrl = `http://localhost:${ports.app}`;
export const inventoryUrl = `http://localhost:${ports.inventory}`;
export const logFile = (name: MemberName | "reset") => join(config.logs, `${name}.log`);

// ---- pm2 ----

type Errback<T> = (error: unknown, value?: T) => void;

interface Listed {
  name: MemberName;
  pid: number;
  pm2_env: {
    status: string;
    namespace: Owner;
    wait_ready: boolean;
    listen_timeout: number;
    /** Metrics the member sent; the tunnel sends its public URL. */
    axm_monitor: { url?: { value: string } };
  };
}

interface BusEvents {
  "log:out": { process: { name: MemberName }; data: string };
  "log:err": { process: { name: MemberName }; data: string };
  "process:event": { event: string; process: { name: MemberName; status: string } };
  "pm2:kill": unknown;
}

interface Bus {
  on<E extends keyof BusEvents>(event: E, listener: (packet: BusEvents[E]) => void): void;
}

/** The part of pm2's API the stack uses. pm2's own types lack `custom` and most of these fields. */
interface Pm2 {
  Client: {
    pingDaemon(answer: (alive: boolean) => void): void;
    client_sock: { close(): void };
  };
  connect(cb: Errback<void>): void;
  disconnect(): void;
  list(cb: Errback<Listed[]>): void;
  describe(name: MemberName, cb: Errback<Listed[]>): void;
  start(file: string, options: { only: MemberName; namespace: Owner }, cb: Errback<void>): void;
  restart(name: MemberName, cb: Errback<void>): void;
  stop(name: MemberName, cb: Errback<void>): void;
  delete(name: "all", cb: Errback<void>): void;
  killDaemon(cb: Errback<void>): void;
  launchBus(cb: Errback<Bus>): void;
}

// Keeps pm2 from printing its own progress lines into each tool's output.
process.env.PM2_PROGRAMMATIC = "true";
const newClient = () =>
  new (pm2 as unknown as { custom: new (options: { pm2_home: string }) => Pm2 }).custom({
    pm2_home: config.home,
  });

function done<T>(run: (cb: Errback<T>) => void): Promise<T> {
  return new Promise((resolve, reject) =>
    run((error, value) => {
      if (!error) return resolve(value as T);
      // pm2 answers with an Error, a list of them, or a bare `{ msg }`.
      const first = [error].flat()[0] as { message?: string; msg?: string };
      reject(new Error(first.message ?? first.msg ?? String(first)));
    }),
  );
}

/** Runs `use` on a connection of its own to the stack's daemon, starting the daemon if needed. */
async function withPm2<T>(use: (client: Pm2) => Promise<T>): Promise<T> {
  const client = newClient();
  await done<void>((cb) => client.connect(cb));
  try {
    return await use(client);
  } finally {
    client.disconnect();
    // After the daemon went, disconnect leaves the connection retrying for good; this ends it.
    client.Client.client_sock.close();
  }
}

const daemonUp = () => new Promise<boolean>((resolve) => newClient().Client.pingDaemon(resolve));

/** What the daemon runs or ran; nothing when no daemon is up, without starting one to ask. */
async function listed(): Promise<Listed[]> {
  return (await daemonUp()) ? withPm2((client) => done<Listed[]>((cb) => client.list(cb))) : [];
}

const STATES: Record<string, MemberState> = { online: "running", launching: "starting" };
const stateOf = (member: Listed | undefined): MemberState =>
  STATES[member?.pm2_env.status ?? ""] ?? "stopped";

// ---- status ----

export interface StackStatus {
  /** Who started the stack, when any member of it runs. */
  owner: Owner | null;
  /** Every member in start order. A member is starting until it has told pm2 it is ready. */
  members: { name: MemberName; state: MemberState }[];
  /** The tunnel's public URL, once it has one. The tunnel is running once Sentry sends to it. */
  tunnelUrl: string | null;
}

export async function stackStatus(): Promise<StackStatus> {
  const all = await listed();
  const find = (name: MemberName) => all.find((member) => member.name === name);
  return {
    owner: all.find((member) => stateOf(member) !== "stopped")?.pm2_env.namespace ?? null,
    members: config.apps.map(({ name }) => ({ name, state: stateOf(find(name)) })),
    tunnelUrl: find("tunnel")?.pm2_env.axm_monitor.url?.value ?? null,
  };
}

// ---- the server's /api ----

let stackToken: { name: Owner; token: string } | undefined;

/**
 * The header the server's /api routes require. Each tool pairs itself as a device named after it
 * (`demo:up`, `demo:control`) with OWNER_SECRET, revoking the device an earlier run of the same tool
 * paired, and keeps the token in memory only.
 */
export async function serverAuth(name: Owner): Promise<{ Authorization: string }> {
  if (stackToken?.name !== name) {
    const paired = await pairReplacing(serverUrl, process.env.OWNER_SECRET ?? "", name);
    stackToken = { name, token: paired.token };
  }
  return bearer(stackToken.token);
}

/** Drops the remembered token, after the server refused it. */
export function forgetServerAuth(): void {
  stackToken = undefined;
}

// ---- starting and stopping ----

/** Has pm2 start or restart a member, and fails unless the member then told pm2 it is ready. */
async function launch(
  client: Pm2,
  name: MemberName,
  start: (cb: Errback<void>) => void,
): Promise<void> {
  const began = Date.now();
  await done(start);
  const env = (await done<Listed[]>((cb) => client.describe(name, cb)))[0]?.pm2_env;
  if (env?.status !== "online") {
    throw new Error(`The ${name} exited before it was ready; see ${logFile(name)}.`);
  }
  // pm2 calls a member online once listen_timeout has passed, ready or not.
  if (env.wait_ready && Date.now() - began >= env.listen_timeout) {
    throw new Error(`The ${name} was not ready after ${env.listen_timeout / 1000} s.`);
  }
}

/** Starts a member with this process's environment, and waits until it is ready. */
export function startMember(name: MemberName, owner: Owner): Promise<void> {
  return withPm2((client) =>
    launch(client, name, (cb) => client.start(CONFIG, { only: name, namespace: owner }, cb)),
  );
}

/** Starts a stopped member again with the environment it had, and waits until it is ready. */
export function restartMember(name: MemberName): Promise<void> {
  return withPm2((client) => launch(client, name, (cb) => client.restart(name, cb)));
}

/**
 * Stops one member; the rest stay up. With `kill` the member gets SIGKILL and no chance to clean
 * up, the way a crash would stop it.
 */
export async function stopMember(name: MemberName, kill = false): Promise<void> {
  await withPm2(async (client) => {
    const member = async () => (await done<Listed[]>((cb) => client.describe(name, cb)))[0];
    const pid = (await member())?.pid;
    if (!kill || !pid) return done<void>((cb) => client.stop(name, cb));
    // pm2 stops a member with SIGINT, which a frozen process cannot handle. It is killed only
    // once pm2 has it as stopping, so that demo:up does not take the exit for a crash.
    process.kill(pid, "SIGSTOP");
    const stopped = done<void>((cb) => client.stop(name, cb));
    while ((await member())?.pm2_env.status === "online") {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    process.kill(pid, "SIGKILL");
    await stopped;
  });
}

export interface Follower {
  /** One line a member wrote. */
  line(name: MemberName, line: string): void;
  /** A member exited without being stopped. */
  exited(name: MemberName): void;
  /** Another process stopped the stack. */
  stopped(): void;
}

/** Who startStack reports to, until this process stops the stack. */
let follower: Follower | undefined;
let stopping: Promise<boolean> | undefined;

/** Stops every member and the daemon. False when no member was running. */
export function stopStack(): Promise<boolean> {
  follower = undefined;
  stopping ??= (async () => {
    if (!(await daemonUp())) return false;
    return withPm2(async (client) => {
      const all = await done<Listed[]>((cb) => client.list(cb));
      // pm2 answers a kill after 3 s whether or not the members have stopped, and a delete only
      // once they have. So they go first.
      if (all.length > 0) await done<void>((cb) => client.delete("all", cb));
      await done<void>((cb) => client.killDaemon(cb));
      return all.some((member) => stateOf(member) !== "stopped");
    });
  })().finally(() => {
    stopping = undefined;
  });
  return stopping;
}

/** Reports what the stack does from now on, over a connection kept for the life of the process. */
async function follow(on: Follower): Promise<void> {
  follower = on;
  const client = newClient();
  await done<void>((cb) => client.connect(cb));
  const bus = await done<Bus>((cb) => client.launchBus(cb));
  const lines = (packet: BusEvents["log:out"]) => {
    for (const line of packet.data.replace(/\r?\n$/, "").split(/\r?\n/)) {
      follower?.line(packet.process.name, line);
    }
  };
  bus.on("log:out", lines);
  bus.on("log:err", lines);
  const asked = new Set<MemberName>();
  bus.on("process:event", ({ event, process: { name, status } }) => {
    if (event !== "exit") return;
    // pm2 reports an exit it asked for twice: with the member stopping, then stopped.
    if (status === "stopping") asked.add(name);
    else if (!asked.delete(name)) follower?.exited(name);
  });
  bus.on("pm2:kill", () => follower?.stopped());
}

/** Installs a demo app's dependencies when they are missing. */
async function installDemoApp(
  name: (typeof DEMO_APPS)[number],
  say: (line: string) => void,
): Promise<void> {
  const dir = fileURLToPath(new URL(`../../../demo/${name}/`, import.meta.url));
  if (existsSync(join(dir, "node_modules"))) return;
  say(`Installing demo/${name} dependencies (npm ci).`);
  const install = spawn("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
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
  owner: Owner;
  tunnel: boolean;
  say?: (line: string) => void;
  /** Told what the stack does from before its first member starts, so demo:up can print it. */
  follower?: Follower;
}

/**
 * Starts the demo apps, the server and then the tunnel, each once the one before is ready. Refuses
 * when a stack is already running. On failure it stops what it started.
 */
export async function startStack(options: StartOptions): Promise<void> {
  if (!process.env.OWNER_SECRET) {
    throw new Error(
      "OWNER_SECRET is not set in oncall-hud/.env. Generate it with `openssl rand -hex 32`; the server needs it to pair the glasses.",
    );
  }
  const { owner } = await stackStatus();
  if (owner) {
    throw new Error(
      `A demo stack started by ${owner} is running. Stop it with \`pnpm demo:down\` first.`,
    );
  }
  for (const name of DEMO_APPS) await installDemoApp(name, options.say ?? (() => {}));
  // A daemon whose members have all exited goes, and so do the logs, which pm2 appends to.
  await stopStack();
  rmSync(config.logs, { recursive: true, force: true });
  if (options.follower) await follow(options.follower);
  try {
    await startMember("app", options.owner);
    await startMember("server", options.owner);
    // An /api route with a device the stack pairs for itself, so a server that refuses the
    // stack's OWNER_SECRET fails here.
    const board = await fetch(`${serverUrl}/api/incidents/active`, {
      headers: await serverAuth(options.owner),
    });
    if (!board.ok) throw new Error("The server refused the device the stack paired for itself.");
    if (options.tunnel) await startMember("tunnel", options.owner);
  } catch (error) {
    await stopStack();
    throw error;
  }
}
