// Restarts only the server of a running demo stack, the way a deploy or a crash would: it stops
// the server (pm2's SIGINT, or SIGKILL with --kill, which gives it no chance to clean up), waits
// `--down <seconds>` (default 5), has pm2 start it again with the environment it had and waits
// until it is ready. The demo app, the tunnel and a demo:up that started the stack stay up.
// Usage: pnpm demo:restart-server [--down <seconds>] [--kill]
import { parseArgs } from "node:util";
import { restartMember, stackStatus, stopMember } from "./demo-stack";

const { values } = parseArgs({
  options: { down: { type: "string" }, kill: { type: "boolean" } },
});
const downMs = Number(values.down ?? "5") * 1000;
const { members } = await stackStatus();
if (members.find((member) => member.name === "server")?.state !== "running") {
  console.error("No demo stack with a server is running; start it with `pnpm demo:up`.");
  process.exit(1);
}
await stopMember("server", values.kill);
console.log(`${values.kill ? "killed" : "stopped"} the server at ${new Date().toISOString()}`);
await new Promise((resolve) => setTimeout(resolve, downMs));
await restartMember("server");
console.log(`the server answers again at ${new Date().toISOString()}`);
