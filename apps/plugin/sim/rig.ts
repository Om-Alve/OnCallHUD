import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bearer } from "@oncall-hud/protocol";
import { type ExtraRoute, ScriptedHub, type Snapshot } from "./hub";

const PLUGIN_DIR = resolve(import.meta.dirname, "..");
export const ARTIFACTS_DIR = resolve(PLUGIN_DIR, "../../artifacts/sim");

export const VITE_PORT = 5183;
export const AUTOMATION_PORT = 9911;
// 8791 is taken by a long-running bridge on the development machine (docs/even-hub-notes.md).
const DEFAULT_HUB_PORT = 8795;

const AUTOMATION = `http://127.0.0.1:${AUTOMATION_PORT}`;

export type InputAction =
  | "up"
  | "down"
  | "click"
  | "double_click"
  | "long_press"
  | "long_press_release"
  | "context_menu";

export interface ConsoleEntry {
  id: number;
  level: string;
  message: string;
  ts: number;
}

export interface PageLine {
  id: number;
  screen: string;
  /** The bridge call that applied the page: "create", "rebuild" or "patch". */
  via: string;
  texts: string[];
}

export interface EffectLine {
  id: number;
  effect: { type: string; [key: string]: unknown };
}

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface RigOptions {
  /** Path the simulator opens on the Vite server. */
  path?: string;
  /** "build" serves a production build (vite build, then vite preview) instead of the dev server.
   * A production build writes no "[page]" or "[effect]" lines, so only the hub and screenshots
   * can observe it. */
  app?: "dev" | "build";
  snapshot: Snapshot;
  extraRoute?: ExtraRoute;
}

export interface ServerRigOptions {
  /** The port apps/server listens on. */
  port: number;
  /** The server's whole environment besides PATH and HOME, so no credential leaks in from the shell. */
  env: Record<string, string>;
}

export interface BaseRig {
  /** Where the plugin connects: the scripted hub or the real server. */
  serverUrl: string;
  /** The HUD token the plugin was built with and the backend requires. */
  hudToken: string;
  /** The Authorization header for the backend's /api routes. */
  apiHeaders: Record<string, string>;
  input(action: InputAction): Promise<void>;
  screenshot(name: string): Promise<string>;
  /** The id of the newest console entry, to pass as `since` later. */
  mark(): Promise<number>;
  console(since?: number): Promise<ConsoleEntry[]>;
  pages(since?: number): Promise<PageLine[]>;
  effects(since?: number): Promise<EffectLine[]>;
  waitFor<T>(
    what: string,
    probe: () => Promise<T | null | undefined | false> | T | null | undefined | false,
    options?: WaitOptions,
  ): Promise<T>;
  /** Waits for a "[page]" line after `since` that satisfies `match`. */
  waitForPage(what: string, since: number, match: (page: PageLine) => boolean): Promise<PageLine>;
  /** Stops the simulator this rig launched and launches it again on the same page, the way the
   * WebView restarts on a phone. Console ids start again from 0 afterwards. */
  relaunchSimulator(): Promise<void>;
  pass(what: string): void;
}

export interface Rig extends BaseRig {
  hub: ScriptedHub;
  hubUrl: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hubPort(): number {
  const raw = process.env.SIM_HUB_PORT;
  if (raw === undefined || raw === "") return DEFAULT_HUB_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`SIM_HUB_PORT must be a port number, got "${raw}"`);
  }
  return port;
}

async function assertPortFree(port: number, owner: string): Promise<void> {
  const server = createServer();
  await new Promise<void>((resolvePort, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(
              `port ${port} (${owner}) is already in use; see \`lsof -nP -iTCP:${port} -sTCP:LISTEN\`` +
                (owner === "scripted hub" ? " or set SIM_HUB_PORT" : ""),
            )
          : error,
      );
    });
    server.listen(port, "127.0.0.1", () => server.close(() => resolvePort()));
  });
}

async function poll<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  options: WaitOptions,
  explain?: () => Promise<string>,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const intervalMs = options.intervalMs ?? 200;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== null && value !== undefined && value !== false) return value;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  let detail = lastError === null ? "" : `\n  last error: ${String(lastError)}`;
  if (explain !== undefined) {
    try {
      detail += `\n${await explain()}`;
    } catch {}
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}${detail}`);
}

class Processes {
  private readonly children: { name: string; child: ChildProcess }[] = [];

  start(
    name: string,
    command: string,
    args: string[],
    env: Record<string, string>,
    options: { cwd?: string; inheritEnv?: boolean } = {},
  ): ChildProcess {
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const log = createWriteStream(join(ARTIFACTS_DIR, `${name}.log`));
    const base =
      options.inheritEnv === false
        ? { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }
        : process.env;
    // Its own process group, so stopping it also stops whatever it spawned (the simulator's
    // npm launcher runs the native binary as a child, and tsx runs the server as one).
    const child = spawn(command, args, {
      cwd: options.cwd ?? PLUGIN_DIR,
      env: { ...base, ...env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.pipe(log);
    child.stderr?.pipe(log);
    this.children.push({ name, child });
    return child;
  }

  async stop(name: string): Promise<void> {
    const index = this.children.findIndex((c) => c.name === name);
    const entry = index >= 0 ? this.children.splice(index, 1)[0] : undefined;
    if (entry !== undefined) await stopGroup(entry.child);
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.children.splice(0).map(({ child }) => stopGroup(child)));
  }
}

async function stopGroup(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-(child.pid as number), sig);
    } catch {}
  };
  signal("SIGTERM");
  const timedOut = await Promise.race([exited.then(() => false), sleep(3000).then(() => true)]);
  if (timedOut) {
    signal("SIGKILL");
    await exited;
  }
}

const SIMULATOR_BIN = join(PLUGIN_DIR, "node_modules/.bin/evenhub-simulator");
const BUILT_IN_MIC = "coreaudio:BuiltInMicrophoneDevice";

/**
 * The microphone the simulator records from: SIM_AUDIO_DEVICE if set, else the Mac's built-in
 * microphone when it is listed. A Bluetooth headset as the system default delivered all-zero PCM
 * on one run and room noise on the next, which makes the voice scenarios flaky.
 */
function audioDeviceArgs(): string[] {
  const chosen = process.env.SIM_AUDIO_DEVICE;
  if (chosen) return ["--aid", chosen];
  try {
    const list = execFileSync(SIMULATOR_BIN, ["--list-audio-input-devices"], { encoding: "utf8" });
    if (list.includes(BUILT_IN_MIC)) return ["--aid", BUILT_IN_MIC];
  } catch {}
  return ["--no-aid"];
}

async function automation(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${AUTOMATION}${path}`, init);
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${path} -> ${response.status}`);
  return response;
}

function parseLine<T>(entry: ConsoleEntry, prefix: string): T | null {
  if (!entry.message.startsWith(prefix)) return null;
  try {
    return JSON.parse(entry.message.slice(prefix.length)) as T;
  } catch {
    return null;
  }
}

function makeRig(
  serverUrl: string,
  hudToken: string,
  relaunchSimulator: () => Promise<void>,
): BaseRig {
  const consoleSince = async (since = -1): Promise<ConsoleEntry[]> => {
    const query = since >= 0 ? `?since_id=${since}` : "";
    const body = (await (await automation(`/api/console${query}`)).json()) as {
      entries: ConsoleEntry[];
    };
    return body.entries.filter((e) => e.id > since);
  };

  const pages = async (since = -1): Promise<PageLine[]> =>
    (await consoleSince(since)).flatMap((entry) => {
      const page = parseLine<{ screen: string; via: string; texts: string[] }>(entry, "[page] ");
      return page === null ? [] : [{ id: entry.id, ...page }];
    });

  const lastPages = async (since: number): Promise<string> => {
    const seen = (await pages(since)).slice(-3);
    if (seen.length === 0) return "  no [page] lines since the marker";
    return seen
      .map((p) => `  [page] ${JSON.stringify({ screen: p.screen, texts: p.texts })}`)
      .join("\n");
  };

  const rig: BaseRig = {
    serverUrl,
    hudToken,
    apiHeaders: bearer(hudToken),
    async input(action) {
      await automation("/api/input", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
    },
    async screenshot(name) {
      const bytes = new Uint8Array(
        await (await automation("/api/screenshot/glasses")).arrayBuffer(),
      );
      mkdirSync(ARTIFACTS_DIR, { recursive: true });
      const file = join(ARTIFACTS_DIR, `${name}.png`);
      writeFileSync(file, bytes);
      return file;
    },
    async mark() {
      const entries = await consoleSince();
      return entries.reduce((max, e) => Math.max(max, e.id), -1);
    },
    console: consoleSince,
    pages,
    async effects(since = -1) {
      return (await consoleSince(since)).flatMap((entry) => {
        const effect = parseLine<EffectLine["effect"]>(entry, "[effect] ");
        return effect === null ? [] : [{ id: entry.id, effect }];
      });
    },
    waitFor(what, probe, options = {}) {
      return poll(what, probe, options);
    },
    waitForPage(what, since, match) {
      return poll(
        what,
        async () => (await pages(since)).filter(match).at(-1),
        { timeoutMs: 20000 },
        () => lastPages(since),
      );
    },
    relaunchSimulator,
    pass(what) {
      console.log(`  ok  ${what}`);
    },
  };
  return rig;
}

/** Keeps the webview console after the simulator is gone, for reading a failed run. */
async function saveConsole(name: string): Promise<void> {
  try {
    const body = (await (await fetch(`${AUTOMATION}/api/console`)).json()) as {
      entries: ConsoleEntry[];
    };
    const lines = body.entries.map((e) => `${e.id}\t${e.level}\t${e.message}`);
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    writeFileSync(join(ARTIFACTS_DIR, `${name}-console.log`), `${lines.join("\n")}\n`);
  } catch {}
}

interface Backend {
  url: string;
  hudToken: string;
  start(processes: Processes): Promise<void>;
  stop(): Promise<void>;
  /** A last check after the body passed. */
  verify?(): Promise<void>;
}

/** A fresh token per run, so a pass shows the plugin presented the one it was built with. */
const runToken = () => randomBytes(24).toString("hex");

const BUILD_DIR = join(ARTIFACTS_DIR, "build");

async function run<R>(
  name: string,
  path: string | undefined,
  app: "dev" | "build",
  backend: Backend,
  makeBody: (base: BaseRig) => R,
  body: (rig: R) => Promise<void>,
): Promise<void> {
  const processes = new Processes();
  let tornDown = false;
  const teardown = async () => {
    if (tornDown) return;
    tornDown = true;
    await saveConsole(name.replace(/[^a-z0-9-]/gi, "-"));
    await processes.stopAll();
    await backend.stop();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    console.error(`\n${name}: ${signal}, shutting down`);
    void teardown().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  console.log(
    `${name}: backend ${backend.url}, vite :${VITE_PORT}, simulator automation :${AUTOMATION_PORT}`,
  );
  let failed = false;
  try {
    await assertPortFree(VITE_PORT, "vite");
    await assertPortFree(AUTOMATION_PORT, "simulator automation");
    await backend.start(processes);

    const vite = join(PLUGIN_DIR, "node_modules/.bin/vite");
    const listen = ["--port", String(VITE_PORT), "--strictPort", "--host", "127.0.0.1"];
    if (app === "build") {
      execFileSync(vite, ["build", "--outDir", BUILD_DIR, "--emptyOutDir"], {
        cwd: PLUGIN_DIR,
        env: { ...process.env, VITE_SERVER_URL: backend.url, VITE_HUD_TOKEN: backend.hudToken },
        stdio: "ignore",
      });
      processes.start("vite", vite, ["preview", "--outDir", BUILD_DIR, ...listen], {});
    } else {
      processes.start("vite", vite, listen, {
        VITE_SERVER_URL: backend.url,
        VITE_HUD_TOKEN: backend.hudToken,
      });
    }
    const appUrl = `http://127.0.0.1:${VITE_PORT}${path ?? "/"}`;
    await poll("the Vite server", async () => (await fetch(appUrl)).ok, { timeoutMs: 20000 });

    const audio = audioDeviceArgs();
    const launchSimulator = async () => {
      processes.start(
        "simulator",
        SIMULATOR_BIN,
        ["--automation-port", String(AUTOMATION_PORT), "--no-glow", ...audio, appUrl],
        {},
      );
      await poll(
        "the simulator automation API",
        async () => (await (await fetch(`${AUTOMATION}/api/ping`)).text()).includes("pong"),
        { timeoutMs: 30000 },
      );
    };
    await launchSimulator();
    const relaunch = async () => {
      await saveConsole(`${name.replace(/[^a-z0-9-]/gi, "-")}-before-relaunch`);
      await processes.stop("simulator");
      await poll(
        "the automation port to close",
        async () => {
          try {
            await assertPortFree(AUTOMATION_PORT, "simulator automation");
            return true;
          } catch {
            return false;
          }
        },
        { timeoutMs: 10000 },
      );
      await launchSimulator();
    };

    await body(makeBody(makeRig(backend.url, backend.hudToken, relaunch)));
    await backend.verify?.();
    console.log(`${name}: PASS`);
  } catch (error) {
    failed = true;
    console.error(`${name}: FAIL\n  ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await teardown();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
  process.exitCode = failed ? 1 : 0;
}

/**
 * Boots the scripted hub, the Vite dev server and the simulator, runs `body`, and tears all three
 * down whatever happens, including Ctrl-C. Exits the process non-zero if `body` throws.
 */
export async function runScenario(
  name: string,
  options: RigOptions,
  body: (rig: Rig) => Promise<void>,
): Promise<void> {
  const port = hubPort();
  const hudToken = runToken();
  const hub = new ScriptedHub(port, options.snapshot, hudToken, options.extraRoute);
  const hubUrl = `http://127.0.0.1:${port}`;
  await run(
    name,
    options.path,
    options.app ?? "dev",
    {
      url: hubUrl,
      hudToken,
      async start() {
        await assertPortFree(port, "scripted hub");
        await hub.start();
      },
      stop: () => hub.stop(),
      async verify() {
        if (hub.refused.length > 0) {
          throw new Error(`the hub refused requests without the HUD token: ${hub.refused}`);
        }
        if (hub.authorized.sockets === 0) throw new Error("no socket presented the HUD token");
        console.log(
          `  ok  every request carried the HUD token (${hub.authorized.sockets} sockets, ${hub.authorized.api} /api requests, 0 refused)`,
        );
      },
    },
    (base): Rig => ({ ...base, hub, hubUrl }),
    body,
  );
}

/** Like runScenario, against the real apps/server started from source with only `options.env`. */
export async function runServerScenario(
  name: string,
  options: ServerRigOptions,
  body: (rig: BaseRig) => Promise<void>,
): Promise<void> {
  const url = `http://127.0.0.1:${options.port}`;
  const serverDir = resolve(PLUGIN_DIR, "../server");
  const hudToken = runToken();
  let stateDir: string | undefined;
  await run(
    name,
    undefined,
    "dev",
    {
      url,
      hudToken,
      async start(processes) {
        await assertPortFree(options.port, "server");
        // A state file of its own: the default one is the developer's, and an incident left open
        // there by an earlier run would be restored into this one.
        stateDir = mkdtempSync(join(tmpdir(), "oncall-sim-"));
        processes.start(
          "server",
          join(serverDir, "node_modules/.bin/tsx"),
          ["src/main.ts"],
          {
            ...options.env,
            PORT: String(options.port),
            HUD_TOKEN: hudToken,
            STATE_FILE: join(stateDir, "state.json"),
          },
          { cwd: serverDir, inheritEnv: false },
        );
        await poll(
          "the OnCall server",
          async () =>
            (await fetch(`${url}/api/incidents/active`, { headers: bearer(hudToken) })).ok,
          { timeoutMs: 20000 },
        );
      },
      async stop() {
        if (stateDir !== undefined) rmSync(stateDir, { recursive: true, force: true });
      },
    },
    (base) => base,
    body,
  );
}

/** Like runServerScenario, against a server that is already running; it is neither started,
 * stopped nor reset here. */
export async function runLiveScenario(
  name: string,
  serverUrl: string,
  hudToken: string,
  body: (rig: BaseRig) => Promise<void>,
): Promise<void> {
  await run(
    name,
    undefined,
    "dev",
    {
      url: serverUrl,
      hudToken,
      async start() {
        let status = 0;
        try {
          await poll(
            `the server at ${serverUrl}`,
            async () => {
              status = (
                await fetch(`${serverUrl}/api/incidents/active`, { headers: bearer(hudToken) })
              ).status;
              return status === 200 || status === 401;
            },
            { timeoutMs: 5000 },
          );
        } catch {
          throw new Error(
            `no OnCall server answers at ${serverUrl}; start the live stack first (pnpm demo:up)`,
          );
        }
        if (status === 401) {
          throw new Error(`the server at ${serverUrl} refused HUD_TOKEN from oncall-hud/.env`);
        }
      },
      async stop() {},
    },
    (base) => base,
    body,
  );
}
