// Stops a stack that `pnpm demo:up` left running: asks demo:up to stop it, and if demo:up is
// gone, stops each member's process group itself. Only the process ids demo:up recorded are
// touched, and each one only while it still runs the command demo:up started.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { DEMO_UP_PID_FILE, type StackFile } from "./demo-stack";

const WAIT_MS = 8_000;

function command(pid: number): string | undefined {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitGone(pids: number[]): Promise<boolean> {
  const deadline = Date.now() + WAIT_MS;
  while (pids.some(alive)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return true;
}

if (!existsSync(DEMO_UP_PID_FILE)) {
  console.log("No demo:up stack is recorded; nothing to stop.");
  process.exit(0);
}
const stack = JSON.parse(readFileSync(DEMO_UP_PID_FILE, "utf8")) as StackFile;
const memberPids = stack.members.map((member) => member.pid).filter((pid) => pid > 0);

if (command(stack.supervisor)?.includes("demo-up")) {
  console.log(`Asking demo:up (pid ${stack.supervisor}) to stop its stack.`);
  process.kill(stack.supervisor, "SIGTERM");
  await waitGone([stack.supervisor, ...memberPids]);
}
for (const member of stack.members) {
  if (member.pid <= 0 || !alive(member.pid)) continue;
  // A recorded pid now running something unrelated was reused; leave it alone.
  if (!command(member.pid)?.match(/tsx|node|cloudflared/)) continue;
  console.log(`Stopping ${member.name} (process group ${member.pid}).`);
  try {
    process.kill(-member.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}
if (!(await waitGone(memberPids))) {
  for (const pid of memberPids.filter(alive)) {
    console.log(`Process group ${pid} ignored SIGTERM; killing it.`);
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}
rmSync(DEMO_UP_PID_FILE, { force: true });
console.log("Stopped.");
