// Starts the whole demo: the two crash targets (demo:app), the server pointed at them and the tunnel
// (demo:tunnel), with each member's output prefixed here. Waits until all three are ready,
// prints how to use the stack, and stops it on Ctrl-C or when a member exits on its own.
// `--no-tunnel` skips the tunnel. `pnpm demo:down` or the control panel stop it from elsewhere.
import { appUrl, inventoryUrl, serverUrl, stackStatus, startStack, stopStack } from "./demo-stack";

const withTunnel = !process.argv.includes("--no-tunnel");
let adapters = "";
let stopping: Promise<never> | undefined;

function say(line: string): void {
  console.log(`[up] ${line}`);
}

function stop(code: number): Promise<never> {
  stopping ??= stopStack().then(() => {
    say("stopped.");
    process.exit(code);
  });
  return stopping;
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
  await startStack({
    owner: "demo:up",
    tunnel: withTunnel,
    say,
    follower: {
      line(name, line) {
        console.log(`${`[${name === "app" ? "demo" : name}]`.padEnd(9)}${line}`);
        if (name === "server" && line.startsWith("adapters: ")) {
          adapters = line.slice("adapters: ".length);
        }
      },
      exited(name) {
        say(`${name} exited; stopping the rest.`);
        void stop(1);
      },
      stopped() {
        say("stopped by demo:down or the control panel.");
        process.exit(0);
      },
    },
  });
} catch (error) {
  if (!stopping) say(error instanceof Error ? error.message : String(error));
  await stop(1);
}

if (!stopping) {
  const tunnelUrl = (await stackStatus()).tunnelUrl ?? "";
  const crashTarget = withTunnel ? tunnelUrl : serverUrl;
  console.log(
    [
      "",
      "──── OnCall HUD demo is up ────",
      `Adapters:  ${adapters || "(not reported)"}`,
      `Demo apps: ${appUrl} (checkout-api), ${inventoryUrl} (inventory-api)`,
      `Server:    ${serverUrl}`,
      `Tunnel:    ${withTunnel ? `${tunnelUrl} (Sentry's webhook points here)` : "off (--no-tunnel)"}`,
      `Crash:     pnpm demo:crash --server ${crashTarget}`,
      "Stop:      Ctrl-C here, `pnpm demo:down`, or Stop in `pnpm demo:control`",
      "",
    ].join("\n"),
  );
  say("healthy.");
}
