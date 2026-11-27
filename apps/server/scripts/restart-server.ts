// Restarts only the server of a running demo stack, the way a deploy or a crash would: it stops
// the server's process group (SIGTERM, or SIGKILL with --kill, which gives it no chance to clean
// up), waits `--down <seconds>` (default 5), starts it again with the same environment and waits
// until it answers. The demo app, the tunnel and the stack's owner stay up.
// Usage: pnpm demo:restart-server [--down <seconds>] [--kill]
import { parseArgs } from "node:util";
import {
  healthy,
  readStack,
  STARTUP_TIMEOUT_MS,
  serverUrl,
  stackConfig,
  startMember,
  stopMember,
  waitFor,
} from "./demo-stack";

const { values } = parseArgs({
  options: { down: { type: "string" }, kill: { type: "boolean" } },
});
const downMs = Number(values.down ?? "5") * 1000;
const cfg = stackConfig();
const stack = readStack(cfg);
if (!stack?.members.some((member) => member.name === "server")) {
  console.error("No demo stack with a server is running; start it with `pnpm demo:up`.");
  process.exit(1);
}
await stopMember(cfg, "server", values.kill ? "SIGKILL" : "SIGTERM");
console.log(`${values.kill ? "killed" : "stopped"} the server at ${new Date().toISOString()}`);
await new Promise((resolve) => setTimeout(resolve, downMs));
startMember(cfg, stack.owner.by, "server");
await waitFor("The server", () => healthy(`${serverUrl(cfg)}/healthz`), STARTUP_TIMEOUT_MS);
console.log(`the server answers again at ${new Date().toISOString()}`);
