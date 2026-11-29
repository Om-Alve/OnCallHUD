import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { crashBurst, LiveCrashSchema } from "./demo-crash";

const serverDir = fileURLToPath(new URL("../", import.meta.url));
const tsx = `${serverDir}node_modules/.bin/tsx`;
// Installing the demo apps needs the network, which pnpm check must not.
const installed = ["checkout-api", "inventory-api"].every((app) =>
  existsSync(fileURLToPath(new URL(`../../../demo/${app}/node_modules`, import.meta.url))),
);
if (!installed) {
  console.warn(
    "SKIPPED demo stack: run `npm ci` in demo/checkout-api and demo/inventory-api to enable",
  );
}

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

function listening(port: string | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(true));
    probe.listen(Number(port), () => probe.close(() => resolve(false)));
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
let appPorts: { checkout: number; inventory: number };
const children: ChildProcess[] = [];

beforeEach(async () => {
  // pm2's sockets live in DEMO_PM2_HOME, and macOS caps a socket path at about 104 characters.
  dir = mkdtempSync(join(tmpdir(), "ds-"));
  appPorts = { checkout: await freePort(), inventory: await freePort() };
  // Fake adapters only: no credential reaches the server, and nothing touches the network.
  env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    SENTRY_WEBHOOK_SECRET: "demo-stack-test",
    OWNER_SECRET: "0123456789abcdef0123456789abcdef",
    PORT: String(await freePort()),
    DEMO_APP_PORT: `${appPorts.checkout},${appPorts.inventory}`,
    DEMO_PLUGIN_PORT: String(await freePort()),
    DEMO_CONTROL_PORT: String(await freePort()),
    STATE_FILE: join(dir, "state.json"),
    DEMO_PM2_HOME: join(dir, "pm2"),
  };
});

afterEach(async () => {
  // Stops every member and the daemon, whatever started them; a no-op when nothing runs.
  await run("scripts/demo-down.ts").exited;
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

async function demoUp() {
  const up = run("scripts/demo-up.ts", ["--no-tunnel"]);
  await until("demo:up healthy", async () =>
    up.output().includes("[up] healthy.") ? true : undefined,
  );
  return up;
}

const portsOpen = async () => [
  await listening(env.PORT),
  await listening(String(appPorts.checkout)),
  await listening(String(appPorts.inventory)),
];

describe.skipIf(!installed)("the demo stack", () => {
  it("demo:up --no-tunnel reports healthy, prefixes output and stops on SIGINT", async () => {
    const up = await demoUp();
    expect(up.output()).toContain(
      "Adapters:  workshop=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake alertSource=fake transcriber=fake",
    );
    expect(up.output()).toContain(
      `Crash:     pnpm demo:crash --server http://localhost:${env.PORT}`,
    );
    expect(up.output()).toMatch(/^\[server\] adapters: workshop=fake/m);
    expect(readFileSync(join(dir, "demo-logs", "server.log"), "utf8")).toContain(
      "adapters: workshop=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake alertSource=fake transcriber=fake",
    );

    process.kill(-(up.child.pid as number), "SIGINT");
    expect(await up.exited).toBe(0);
    expect(up.output()).toContain("[up] stopped.");
    expect(await portsOpen()).toEqual([false, false, false]);
  }, 90_000);

  it("crashes the real demo apps every way the live trigger names, each in its own function", async () => {
    await demoUp();
    for (const crash of LiveCrashSchema.options) {
      const port = crash === "inventory" ? appPorts.inventory : appPorts.checkout;
      const url = `http://localhost:${port}`;
      expect(await crashBurst({ url, crash, crashes: 2, spreadMs: 0 })).toBe(2);
    }
    const log = readFileSync(join(dir, "demo-logs", "app.log"), "utf8");
    expect(log).toMatch(
      /TypeError: Cannot read properties of undefined \(reading 'price'\)\n\s+at firstItemPromotion \(\S+src\/checkout\.ts:/,
    );
    expect(log).toMatch(
      /TypeError: Cannot set properties of undefined \(setting 'quantity'\)\n\s+at CartStore\.setQuantity \(\S+src\/carts\.ts:/,
    );
    expect(log).toMatch(
      /TypeError: Cannot read properties of undefined \(reading 'basisPoints'\)\n\s+at tax \(\S+src\/checkout\.ts:/,
    );
    expect(log).toMatch(
      /RangeError: Invalid array length\n\s+at Inventory\.reserveStock \(\S+src\/inventory\.ts:/,
    );
  }, 90_000);

  it("demo:up rides out restart-server --kill, and stops the rest when a member dies", async () => {
    const up = await demoUp();
    const restart = run("scripts/restart-server.ts", ["--down", "0", "--kill"]);
    expect(await restart.exited).toBe(0);
    expect(restart.output()).toContain("the server answers again");
    expect((await fetch(`http://localhost:${env.PORT}/healthz`)).status).toBe(200);
    expect(up.child.exitCode).toBe(null);
    expect(up.output()).not.toMatch(/^\[up\] \w+ exited/m);

    // The pm2 CLI prints its banner the first time it meets a home, so the pid is the last line.
    const pid = execFileSync("node_modules/.bin/pm2", ["pid", "server"], {
      cwd: serverDir,
      env: { ...env, PM2_HOME: env.DEMO_PM2_HOME },
      encoding: "utf8",
    });
    process.kill(Number(pid.trim().split("\n").at(-1)), "SIGKILL");
    expect(await up.exited).toBe(1);
    expect(up.output()).toContain("[up] server exited; stopping the rest.");
    expect(up.output()).toContain("[up] stopped.");
    expect(await portsOpen()).toEqual([false, false, false]);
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
        owner: "demo:up" | "demo:control" | null;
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
    return { status, post, settled };
  };

  const states = (processes: { name: string; state: string }[]) =>
    Object.fromEntries(processes.map((p) => [p.name, p.state]));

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
    expect(afterStart.owner).toBe("demo:control");
    expect(states(afterStart.processes)).toEqual({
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
    expect(await portsOpen()).toEqual([false, false, false]);
  }, 90_000);

  it("the panel shows a stack demo:up started as running and stops it", async () => {
    const up = await demoUp();
    const { status, post, settled } = await panel();
    const shown = await status();
    expect(shown.owner).toBe("demo:up");
    expect(states(shown.processes)).toEqual({
      app: "running",
      server: "running",
      tunnel: "stopped",
      plugin: "stopped",
      simulator: "stopped",
    });

    expect((await post("stop")).status).toBe(202);
    await settled("stop");
    expect(await up.exited).toBe(0);
    expect(up.output()).toContain("[up] stopped by demo:down or the control panel.");
    expect(await portsOpen()).toEqual([false, false, false]);
  }, 90_000);

  it("demo:down stops a stack the panel started", async () => {
    const { post, settled } = await panel();
    await post("start", { tunnel: false, plugin: false, simulator: false });
    await settled("start");
    const down = run("scripts/demo-down.ts");
    expect(await down.exited).toBe(0);
    expect(down.output()).toContain("Stopped.");
    expect(await portsOpen()).toEqual([false, false, false]);
  }, 90_000);
});
