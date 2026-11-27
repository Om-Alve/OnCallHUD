import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appUrl,
  forgetServerAuth,
  readStack,
  type StackConfig,
  stackConfig,
  stackStatus,
  startStack,
  stopStack,
} from "../scripts/demo-stack";
import { crashBurst, LiveCrashSchema } from "./demo-crash";

const serverDir = fileURLToPath(new URL("../", import.meta.url));
const tsx = `${serverDir}node_modules/.bin/tsx`;
const demoModules = fileURLToPath(
  new URL("../../../demo/checkout-api/node_modules", import.meta.url),
);
// Installing the demo app needs the network, which pnpm check must not.
const installed = existsSync(demoModules);
if (!installed) console.warn("SKIPPED demo stack: run `npm ci` in demo/checkout-api to enable");

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(true));
    probe.listen(port, () => probe.close(() => resolve(false)));
  });
}

async function until<T>(what: string, probe: () => Promise<T | undefined>, ms = 60_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

let dir: string;
let env: NodeJS.ProcessEnv;
let cfg: StackConfig;
const children: ChildProcess[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "oncall-demo-stack-"));
  // Fake adapters only: no credential reaches the server, and nothing touches the network.
  env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SENTRY_WEBHOOK_SECRET: "demo-stack-test",
    OWNER_SECRET: "0123456789abcdef0123456789abcdef",
    PORT: String(await freePort()),
    DEMO_APP_PORT: String(await freePort()),
    DEMO_PLUGIN_PORT: String(await freePort()),
    DEMO_CONTROL_PORT: String(await freePort()),
    STATE_FILE: join(dir, "state.json"),
    DEMO_UP_PID_FILE: join(dir, "demo-up.json"),
  };
  cfg = stackConfig(env);
});

afterEach(async () => {
  await stopStack(cfg);
  // The next test's server has its own devices file, so the token paired here means nothing there.
  forgetServerAuth();
  // tsx runs the script in a child process, so the whole group is stopped, not only tsx.
  for (const child of children.splice(0)) {
    if (child.pid === undefined) continue;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

function run(script: string, args: string[] = []) {
  const child = spawn(tsx, [script, ...args], {
    cwd: serverDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  children.push(child);
  let output = "";
  const onData = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, exited, output: () => output };
}

const states = async () =>
  Object.fromEntries((await stackStatus(cfg)).members.map((m) => [m.name, m.state]));

describe.skipIf(!installed)("the demo stack", () => {
  it("starts the demo app and the server, reports healthy and stops cleanly", async () => {
    await startStack(cfg, { owner: "demo:up", tunnel: false });
    expect(await states()).toEqual({
      app: "running",
      server: "running",
      tunnel: "stopped",
      plugin: "stopped",
      simulator: "stopped",
    });
    expect(readStack(cfg)?.members.map((m) => m.name)).toEqual(["app", "server"]);
    const adapters = readFileSync(join(dir, "demo-logs", "server.log"), "utf8");
    expect(adapters).toContain(
      "adapters: workshop=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake alertSource=fake transcriber=fake",
    );

    expect(await stopStack(cfg)).toBe(true);
    expect([await listening(cfg.serverPort), await listening(cfg.appPort)]).toEqual([false, false]);
    expect(existsSync(cfg.stackFile)).toBe(false);
  }, 90_000);

  it("crashes the real demo app both ways the live trigger names, in two functions", async () => {
    await startStack(cfg, { owner: "demo:up", tunnel: false });
    for (const crash of LiveCrashSchema.options) {
      expect(await crashBurst({ url: appUrl(cfg), crash, crashes: 2, spreadMs: 0 })).toBe(2);
    }
    const log = readFileSync(join(dir, "demo-logs", "app.log"), "utf8");
    expect(log).toMatch(
      /TypeError: Cannot read properties of undefined \(reading 'price'\)\n\s+at firstItemPromotion \(\S+src\/checkout\.ts:/,
    );
    expect(log).toMatch(
      /TypeError: Cannot set properties of undefined \(setting 'quantity'\)\n\s+at CartStore\.setQuantity \(\S+src\/carts\.ts:/,
    );
  }, 90_000);

  it("demo:up --no-tunnel reports healthy, prefixes output and stops on SIGINT", async () => {
    const up = run("scripts/demo-up.ts", ["--no-tunnel"]);
    await until("demo:up healthy", async () =>
      up.output().includes("[up] healthy.") ? true : undefined,
    );
    expect(up.output()).toContain(
      "Adapters:  workshop=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake alertSource=fake transcriber=fake",
    );
    expect(up.output()).toContain(
      `Crash:     pnpm demo:crash --server http://localhost:${cfg.serverPort}`,
    );
    // demo:up copies each member's log every 200 ms, so its prefixed lines can trail "healthy.".
    await until("the server's prefixed adapters line", async () =>
      /^\[server\] adapters: workshop=fake/m.test(up.output()) ? true : undefined,
    );
    expect(readStack(cfg)?.owner.by).toBe("demo:up");

    process.kill(-(up.child.pid as number), "SIGINT");
    expect(await up.exited).toBe(0);
    expect(up.output()).toContain("[up] stopped.");
    expect([await listening(cfg.serverPort), await listening(cfg.appPort)]).toEqual([false, false]);
    expect(existsSync(cfg.stackFile)).toBe(false);
  }, 90_000);

  const panel = async () => {
    const control = run("scripts/demo-control.ts");
    const base = `http://127.0.0.1:${env.DEMO_CONTROL_PORT}`;
    await until("the panel", async () =>
      control.output().includes("Demo control panel:") ? true : undefined,
    );
    const status = async () =>
      (await (await fetch(`${base}/api/status`)).json()) as {
        busy: string | null;
        lastAction: { action: string; ok: boolean; message: string } | null;
        owner: { by: string } | null;
        processes: { name: string; state: string }[];
        snapshot: { type: string } | null;
      };
    const post = (action: string, body: unknown = {}, headers = { "x-demo-control": "1" }) =>
      fetch(`${base}/api/${action}`, { method: "POST", headers, body: JSON.stringify(body) });
    const settled = (action: string) =>
      until(`the panel's ${action}`, async () => {
        const s = await status();
        return s.busy === null && s.lastAction?.action === action ? s : undefined;
      });
    return { control, status, post, settled };
  };

  it("the panel starts and stops the stack through its endpoints", async () => {
    const { status, post, settled } = await panel();
    expect((await post("start", {}, { "x-demo-control": "0" })).status).toBe(403);

    const started = await post("start", { tunnel: false, plugin: false, simulator: false });
    expect(started.status).toBe(202);
    const afterStart = await settled("start");
    expect(afterStart.lastAction).toEqual({
      action: "start",
      ok: true,
      message: "Demo is up without a tunnel.",
      at: expect.any(Number),
    });
    expect(afterStart.owner?.by).toBe("demo:control");
    expect(Object.fromEntries(afterStart.processes.map((p) => [p.name, p.state]))).toEqual({
      app: "running",
      server: "running",
      tunnel: "stopped",
      plugin: "stopped",
      simulator: "stopped",
    });

    // The panel reads the snapshot and fires the crash through /api, with the device it paired.
    await until("the panel's snapshot", async () =>
      (await status()).snapshot?.type === "BOARD" ? true : undefined,
    );
    expect((await post("trigger")).status).toBe(202);
    expect((await settled("trigger")).lastAction).toEqual({
      action: "trigger",
      ok: true,
      message: "12 crashing checkouts sent; Sentry's alert usually arrives in 16–25 s.",
      at: expect.any(Number),
    });

    expect((await post("stop")).status).toBe(202);
    expect((await settled("stop")).lastAction?.ok).toBe(true);
    expect((await status()).owner).toBe(null);
    expect([await listening(cfg.serverPort), await listening(cfg.appPort)]).toEqual([false, false]);
  }, 90_000);

  it("the panel shows a stack demo:up started as running and stops it", async () => {
    const up = run("scripts/demo-up.ts", ["--no-tunnel"]);
    await until("demo:up healthy", async () =>
      up.output().includes("[up] healthy.") ? true : undefined,
    );
    const { status, post, settled } = await panel();
    const shown = await status();
    expect(shown.owner?.by).toBe("demo:up");
    expect(shown.processes.filter((p) => p.state === "running").map((p) => p.name)).toEqual([
      "app",
      "server",
    ]);

    expect((await post("stop")).status).toBe(202);
    await settled("stop");
    expect(await up.exited).toBe(0);
    expect(up.output()).toContain("[up] SIGTERM: stopping the stack.");
    expect([await listening(cfg.serverPort), await listening(cfg.appPort)]).toEqual([false, false]);
  }, 90_000);

  it("demo:down stops a stack the panel started", async () => {
    const { post, settled } = await panel();
    await post("start", { tunnel: false, plugin: false, simulator: false });
    await settled("start");
    const down = run("scripts/demo-down.ts");
    expect(await down.exited).toBe(0);
    expect(down.output()).toContain("Stopped.");
    expect([await listening(cfg.serverPort), await listening(cfg.appPort)]).toEqual([false, false]);
    expect(existsSync(cfg.stackFile)).toBe(false);
  }, 90_000);
});
