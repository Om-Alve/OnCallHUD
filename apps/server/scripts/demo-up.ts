// Starts the whole demo: the crash target (demo:app), the server pointed at it and the tunnel
// (demo:tunnel), with each member's output prefixed here. Waits until all three are healthy,
// prints how to use the stack, and stops it on Ctrl-C or when a member exits on its own.
// `--no-tunnel` skips the tunnel. `pnpm demo:down` or the control panel stop it from elsewhere.
import {
  adaptersOf,
  appUrl,
  exitedOnItsOwn,
  followLog,
  logPath,
  type Started,
  serverUrl,
  stackConfig,
  startStack,
  stopStack,
  tunnelOf,
} from "./demo-stack";

const cfg = stackConfig();
const withTunnel = !process.argv.includes("--no-tunnel");
const followers: (() => void)[] = [];
let stopping = false;

function say(line: string): void {
  console.log(`[up] ${line}`);
}

async function stop(code: number): Promise<never> {
  stopping = true;
  await stopStack(cfg, say);
  for (const unfollow of followers) unfollow();
  say("stopped.");
  process.exit(code);
}

function follow(started: Started): void {
  const prefix = `[${started.name === "app" ? "demo" : started.name}]`.padEnd(9);
  followers.push(followLog(logPath(cfg, started.name), (line) => console.log(`${prefix}${line}`)));
  void started.exited.then(() => {
    if (stopping || !exitedOnItsOwn(cfg, started)) return;
    const { exitCode, signalCode } = started.child;
    say(
      `${started.name} exited (${exitCode ?? signalCode ?? "did not start"}); stopping the rest.`,
    );
    void stop(1);
  });
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (!stopping) {
      say(`${signal}: stopping the stack.`);
      void stop(0);
    }
  });
}

try {
  await startStack(cfg, { owner: "demo:up", tunnel: withTunnel, say, onStart: follow });
} catch (error) {
  if (!stopping) {
    say(error instanceof Error ? error.message : String(error));
    for (const unfollow of followers) unfollow();
    process.exit(1);
  }
}

const tunnelUrl = tunnelOf(cfg).url ?? "";
const crashTarget = withTunnel ? tunnelUrl : serverUrl(cfg);
console.log(
  [
    "",
    "──── OnCall HUD demo is up ────",
    `Adapters:  ${adaptersOf(cfg) || "(not reported)"}`,
    `Demo app:  ${appUrl(cfg)}`,
    `Server:    ${serverUrl(cfg)}`,
    `Tunnel:    ${withTunnel ? `${tunnelUrl} (Sentry's webhook points here)` : "off (--no-tunnel)"}`,
    `Crash:     curl -X POST -H "Authorization: Bearer $(sed -n 's/^HUD_TOKEN=//p' .env)" ${crashTarget}/api/demo/trigger-crash`,
    "Stop:      Ctrl-C here, `pnpm demo:down`, or Stop in `pnpm demo:control`",
    "",
  ].join("\n"),
);
say("healthy.");
