import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bearer } from "@oncall-hud/protocol";
import { type ExtraRoute, ScriptedHub, type Snapshot } from "./hub";
import { approveCode, codeOnPage, listDevices, pairDevice, revokeDevices } from "./owner";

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
  /** "manual" leaves the plugin on its pairing screen for the body to pair; by default the rig
   * approves the code the lens shows before the body runs. */
  pairing?: "auto" | "manual";
}

/** The name the rig pairs the simulator's glasses under. */
export const SIM_DEVICE_NAME = "Sim G2";

export interface BaseRig {
  /** Where the plugin connects: the scripted hub or the real server. */
  serverUrl: string;
  /** OWNER_SECRET of the backend, or null for the scripted hub, which approves codes itself. */
  ownerSecret: string | null;
  /** The Authorization header for the backend's /api routes: a device the rig paired for itself,
   * not the plugin's. */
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
const STORAGE_FLUSH_MS = 2000;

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
  ownerSecret: string | null,
  apiToken: string,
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
    ownerSecret,
    apiHeaders: bearer(apiToken),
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
  ownerSecret: string | null;
  start(processes: Processes): Promise<void>;
  stop(): Promise<void>;
  /** A device token for the rig's own /api requests, once the backend is up. */
  apiToken(): Promise<string>;
  /** Pairs the plugin on the lens the way its owner would, before the body runs; absent when the
   * body pairs it. */
  pairPlugin?(rig: BaseRig): Promise<void>;
  /** A last check after the body passed. */
  verify?(): Promise<void>;
}

/** A fresh owner secret per run of the real server. */
const runSecret = () => randomBytes(24).toString("hex");

/** Approves the code the plugin shows on the lens (read from its "[page]" line) with the owner
 * secret, and waits until the server lists the glasses as connected. */
async function pairOnServer(rig: BaseRig, ownerSecret: string, since: number): Promise<void> {
  // Glasses an earlier run paired under this name are sent back to pairing, so every run shows a
  // code, also against a server that outlives runs.
  await revokeDevices(rig.serverUrl, ownerSecret, SIM_DEVICE_NAME);
  const page = await rig.waitForPage(
    "the pairing screen with a code",
    since,
    (p) => p.screen === "pair" && codeOnPage(p.texts) !== undefined,
  );
  const code = codeOnPage(page.texts) as string;
  await approveCode(rig.serverUrl, ownerSecret, code, SIM_DEVICE_NAME);
  await rig.waitFor(
    "the paired glasses to connect",
    async () =>
      (await listDevices(rig.serverUrl, ownerSecret)).some(
        (d) => d.name === SIM_DEVICE_NAME && d.connected > 0,
      ),
    { timeoutMs: 20000 },
  );
  rig.pass(`paired the glasses with code ${code} through the owner API`);
}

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
        env: { ...process.env, VITE_SERVER_URL: backend.url },
        stdio: "ignore",
      });
      processes.start("vite", vite, ["preview", "--outDir", BUILD_DIR, ...listen], {});
    } else {
      processes.start("vite", vite, listen, { VITE_SERVER_URL: backend.url });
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

    const rig = makeRig(backend.url, backend.ownerSecret, await backend.apiToken(), relaunch);
    if (backend.pairPlugin !== undefined) {
      await backend.pairPlugin(rig);
      // Launched again, the plugin starts from its stored token, so the body sees it come up
      // paired from the first page, as a scenario did when the token was built in. The WebView
      // writes localStorage to disk a moment after setItem; killed sooner, it forgets the token.
      await sleep(STORAGE_FLUSH_MS);
      await relaunch();
    }
    await body(makeBody(rig));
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
  const hub = new ScriptedHub(port, options.snapshot, options.extraRoute);
  const hubUrl = `http://127.0.0.1:${port}`;
  await run(
    name,
    options.path,
    options.app ?? "dev",
    {
      url: hubUrl,
      ownerSecret: null,
      async start() {
        await assertPortFree(port, "scripted hub");
        await hub.start();
      },
      stop: () => hub.stop(),
      apiToken: async () => hub.issue("sim rig"),
      // A production build logs no "[page]" lines, so the code comes from the hub that issued it.
      async pairPlugin(rig) {
        const code = await rig.waitFor(
          "a pairing code from the plugin",
          () => hub.pendingCodes()[0],
          {
            timeoutMs: 30000,
          },
        );
        hub.approve(code, SIM_DEVICE_NAME);
        await rig.waitFor("the paired plugin's socket", () => hub.clients > 0, {
          timeoutMs: 20000,
        });
        // The token a previous run left in the WebView is refused before the plugin pairs.
        const stale = hub.refused.splice(0);
        rig.pass(
          `paired the plugin with code ${code}${stale.length > 0 ? ` (its stale token was refused ${stale.length}×)` : ""}`,
        );
      },
      async verify() {
        if (hub.refused.length > 0) {
          throw new Error(`the hub refused requests without a device token: ${hub.refused}`);
        }
        if (hub.authorized.sockets === 0) throw new Error("no socket presented a device token");
        console.log(
          `  ok  every request after pairing carried the device token (${hub.authorized.sockets} sockets, ${hub.authorized.api} /api requests, 0 refused)`,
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
  const ownerSecret = runSecret();
  let stateDir: string | undefined;
  await run(
    name,
    undefined,
    "dev",
    {
      url,
      ownerSecret,
      apiToken: () => pairDevice(url, ownerSecret, "sim rig"),
      ...(options.pairing === "manual"
        ? {}
        : { pairPlugin: (rig: BaseRig) => pairOnServer(rig, ownerSecret, -1) }),
      async start(processes) {
        await assertPortFree(options.port, "server");
        // A state file of its own, and the devices file beside it: the defaults are the
        // developer's, and an incident left open there by an earlier run would be restored into
        // this one.
        stateDir = mkdtempSync(join(tmpdir(), "oncall-sim-"));
        processes.start(
          "server",
          join(serverDir, "node_modules/.bin/tsx"),
          ["src/main.ts"],
          {
            ...options.env,
            PORT: String(options.port),
            OWNER_SECRET: ownerSecret,
            STATE_FILE: join(stateDir, "state.json"),
          },
          { cwd: serverDir, inheritEnv: false },
        );
        await poll("the OnCall server", async () => (await fetch(`${url}/healthz`)).ok, {
          timeoutMs: 20000,
        });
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
 * stopped nor reset here. The rig pairs the glasses and itself with the server's OWNER_SECRET,
 * revoking the devices an earlier run paired under the same names. */
export async function runLiveScenario(
  name: string,
  serverUrl: string,
  ownerSecret: string,
  body: (rig: BaseRig) => Promise<void>,
): Promise<void> {
  await run(
    name,
    undefined,
    "dev",
    {
      url: serverUrl,
      ownerSecret,
      async start() {
        try {
          await poll(
            `the server at ${serverUrl}`,
            async () => (await fetch(`${serverUrl}/healthz`)).ok,
            {
              timeoutMs: 5000,
            },
          );
        } catch {
          throw new Error(
            `no OnCall server answers at ${serverUrl}; start the live stack first (pnpm demo:up)`,
          );
        }
        try {
          await listDevices(serverUrl, ownerSecret);
        } catch (error) {
          throw new Error(
            `the server at ${serverUrl} refused OWNER_SECRET from oncall-hud/.env: ${String(error)}`,
          );
        }
      },
      async stop() {},
      async apiToken() {
        await revokeDevices(serverUrl, ownerSecret, "sim:live rig");
        return pairDevice(serverUrl, ownerSecret, "sim:live rig");
      },
      pairPlugin: (rig) => pairOnServer(rig, ownerSecret, -1),
    },
    (base) => base,
    body,
  );
}
