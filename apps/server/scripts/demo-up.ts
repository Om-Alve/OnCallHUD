// Starts the whole demo: the crash target (demo:app), the server pointed at it and the tunnel
// (demo:tunnel), each in its own process group with prefixed output. Waits until all three are
// healthy, prints how to use the stack, and stops all three on Ctrl-C. `--no-tunnel` skips the
// tunnel. `pnpm demo:down` stops a stack whose terminal is gone.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DEMO_UP_PID_FILE, type StackFile } from "./demo-stack";

const serverDir = fileURLToPath(new URL("../", import.meta.url));
const appDir = fileURLToPath(new URL("../../../demo/checkout-api/", import.meta.url));
const tsx = `${serverDir}node_modules/.bin/tsx`;
const withTunnel = !process.argv.includes("--no-tunnel");
const serverPort = Number(process.env.PORT ?? "8787");
const demoPort = Number(process.env.DEMO_APP_PORT ?? "8781");
const STARTUP_TIMEOUT_MS = 60_000;
const TUNNEL_TIMEOUT_MS = 90_000;
const STOP_GRACE_MS = 5_000;

interface Member {
  name: string;
  child: ChildProcess;
  exited: Promise<void>;
}

const members: Member[] = [];
let stopping = false;
let adapters = "";
let tunnelUrl = "";

function say(line: string): void {
  console.log(`[up] ${line}`);
}

function spawnPrefixed(
  name: string,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Member {
  // A group of its own, so stopping it also stops what it spawned (tsx's node, cloudflared).
  const child = spawn(command, args, {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const prefix = `[${name}]`.padEnd(9);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => {
      console.log(`${prefix}${line}`);
      if (name === "server" && line.startsWith("adapters: ")) adapters = line.slice(10);
      const url = /^Tunnel: (https:\/\/\S+)/.exec(line)?.[1];
      if (name === "tunnel" && url) tunnelUrl = url;
    });
  }
  const exited = new Promise<void>((resolve) => {
    child.on("exit", () => resolve());
    child.on("error", (error) => {
      say(`${name} could not start: ${error.message}`);
      resolve();
    });
  });
  return { name, child, exited };
}

/** A member of the stack: when it exits on its own, the rest is stopped too. */
function start(
  name: string,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): void {
  const member = spawnPrefixed(name, command, args, options);
  members.push(member);
  void member.exited.then(() => {
    if (stopping) return;
    const { exitCode, signalCode } = member.child;
    say(`${name} exited (${exitCode ?? signalCode ?? "did not start"}); stopping the rest.`);
    void stop(1);
  });
  writeStackFile();
}

function writeStackFile(): void {
  const stack: StackFile = {
    supervisor: process.pid,
    members: members.map(({ name, child }) => ({ name, pid: child.pid ?? 0 })),
  };
  mkdirSync(dirname(DEMO_UP_PID_FILE), { recursive: true });
  writeFileSync(DEMO_UP_PID_FILE, `${JSON.stringify(stack)}\n`);
}

function signalGroup(member: Member, signal: NodeJS.Signals): void {
  if (member.child.pid === undefined || member.child.exitCode !== null) return;
  try {
    process.kill(-member.child.pid, signal);
  } catch {
    // Already gone.
  }
}

async function stop(code: number): Promise<never> {
  stopping = true;
  for (const member of members) signalGroup(member, "SIGTERM");
  const all = Promise.all(members.map((member) => member.exited));
  const grace = new Promise<"late">((resolve) =>
    setTimeout(() => resolve("late"), STOP_GRACE_MS).unref(),
  );
  if ((await Promise.race([all, grace])) === "late") {
    for (const member of members) signalGroup(member, "SIGKILL");
    await all;
  }
  rmSync(DEMO_UP_PID_FILE, { force: true });
  say("stopped.");
  process.exit(code);
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}

async function healthy(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!stopping) {
    if (await check()) return;
    if (Date.now() > deadline) {
      say(`${what} is not healthy after ${timeoutMs / 1000} s.`);
      await stop(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (!stopping) {
      say(`${signal}: stopping the stack.`);
      void stop(0);
    }
  });
}

if (existsSync(DEMO_UP_PID_FILE)) {
  say(`${DEMO_UP_PID_FILE} exists: a stack may already be running. Run \`pnpm demo:down\` first.`);
  process.exit(1);
}
for (const [name, port] of [
  ["server", serverPort],
  ["demo app", demoPort],
] as const) {
  if (!(await portFree(port))) {
    say(
      `Port ${port} for the ${name} is taken. Free it or set ${name === "server" ? "PORT" : "DEMO_APP_PORT"}.`,
    );
    process.exit(1);
  }
}

if (!existsSync(`${appDir}node_modules`)) {
  say("Installing demo/checkout-api dependencies (npm ci).");
  const install = spawnPrefixed("npm", "npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: appDir,
    env: process.env,
  });
  await install.exited;
  const code = install.child.exitCode;
  if (code !== 0) {
    say(`npm ci failed with exit code ${code}.`);
    process.exit(1);
  }
}

const demoUrl = `http://localhost:${demoPort}`;
const serverUrl = `http://localhost:${serverPort}`;
start("demo", tsx, ["scripts/demo-app.ts"], {
  cwd: serverDir,
  env: { ...process.env, DEMO_APP_PORT: String(demoPort) },
});
start("server", tsx, ["src/main.ts"], {
  cwd: serverDir,
  env: { ...process.env, PORT: String(serverPort), DEMO_APP_URL: demoUrl },
});

await waitFor("The demo app", () => healthy(`${demoUrl}/healthz`), STARTUP_TIMEOUT_MS);
await waitFor("The server", () => healthy(`${serverUrl}/healthz`), STARTUP_TIMEOUT_MS);
if (withTunnel) {
  start("tunnel", tsx, ["scripts/demo-tunnel.ts"], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(serverPort) },
  });
  await waitFor(
    "The server through the tunnel",
    async () => tunnelUrl !== "" && (await healthy(`${tunnelUrl}/healthz`)),
    TUNNEL_TIMEOUT_MS,
  );
}

const crashTarget = withTunnel ? tunnelUrl : serverUrl;
console.log(
  [
    "",
    "──── OnCall HUD demo is up ────",
    `Adapters:  ${adapters || "(not reported)"}`,
    `Demo app:  ${demoUrl}`,
    `Server:    ${serverUrl}`,
    `Tunnel:    ${withTunnel ? `${tunnelUrl} (Sentry's webhook points here)` : "off (--no-tunnel)"}`,
    `Crash:     curl -X POST ${crashTarget}/api/demo/trigger-crash`,
    "Stop:      Ctrl-C here, or `pnpm demo:down` from another terminal",
    "",
  ].join("\n"),
);
say("healthy.");
