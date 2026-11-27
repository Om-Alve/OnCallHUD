import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { parseServerMessage } from "@oncall-hud/protocol";
import { CONNECTION_MARK } from "../src/screens/chrome";
import { codeOnPage } from "./owner";
import { type BaseRig, type PageLine, runServerScenario, SIM_DEVICE_NAME } from "./rig";

// Pairing from a fresh plugin to the inbox and back: the code on the lens, the owner's approval
// through `pnpm --filter @oncall-hud/server pair`, the board, an accept the server stamps with the
// glasses' name, a relaunch that reconnects with the stored token, and a revoke through
// `devices revoke` that sends the lens back to pairing with the reason.

const SERVER_PORT = 8799;
const SERVER_DIR = resolve(import.meta.dirname, "../../server");
const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const has = (page: PageLine, fragment: string) => page.texts.some((t) => t.includes(fragment));
const online = (page: PageLine) => (page.texts.at(-1) ?? "").endsWith(CONNECTION_MARK.online);

function fail(message: string): never {
  throw new Error(message);
}

/** Runs one of the server's owner scripts as pnpm would, with OWNER_SECRET alone from the rig. */
async function ownerScript(rig: BaseRig, script: string, args: string[]): Promise<string> {
  const { stdout } = await run(
    resolve(SERVER_DIR, "node_modules/.bin/tsx"),
    [`scripts/${script}.ts`, ...args, "--server", rig.serverUrl],
    {
      cwd: SERVER_DIR,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        OWNER_SECRET: rig.ownerSecret ?? "",
      },
    },
  );
  return stdout.trim();
}

async function holdFor(rig: BaseRig, ms: number): Promise<void> {
  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(ms - (Date.now() - pressedAt));
  await rig.input("long_press_release");
}

const env = {
  SENTRY_WEBHOOK_SECRET: "sim-pair",
  FAKE_AGENT_STEP_MS: "600",
  // Long enough that the accepted fix stays in the watch while the scenario reads the board.
  WATCH_MS: "600000",
  WATCH_GRACE_MS: "1000",
};

await runServerScenario("sim:pair", { port: SERVER_PORT, env, pairing: "manual" }, async (rig) => {
  // 1. A fresh server knows no glasses: whatever the WebView kept, the lens shows a code.
  const codePage = await rig.waitForPage(
    "the pairing screen with a code",
    -1,
    (p) => p.screen === "pair" && codeOnPage(p.texts) !== undefined && has(p, "Valid until"),
  );
  const code = codeOnPage(codePage.texts) as string;
  rig.pass(`the lens shows pairing code ${code}: ${JSON.stringify(codePage.texts.slice(4))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("pair-1-code")}`);

  // 2. The owner approves it with the script.
  const approveMark = await rig.mark();
  const approved = await ownerScript(rig, "pair", [code, "--name", SIM_DEVICE_NAME]);
  rig.pass(`pair: ${approved}`);
  await rig.waitForPage(
    "standby online after the approval",
    approveMark,
    (p) => p.screen === "standby" && online(p),
  );
  rig.pass("the glasses collected their token and reached standby, online");
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("pair-2-standby")}`);

  const listed = await ownerScript(rig, "devices", ["list"]);
  const line = listed.split("\n").find((l) => l.includes(SIM_DEVICE_NAME)) ?? "";
  const deviceId = /^(dev_[0-9a-f]+) /.exec(line)?.[1];
  if (deviceId === undefined || !line.endsWith("connected now")) {
    fail(`devices list does not show the glasses connected: ${listed}`);
  }
  rig.pass(`devices list: ${line}`);

  // 3. An accept from these glasses is stamped with their identity by the server.
  const crashMark = await rig.mark();
  const crash = await fetch(`${rig.serverUrl}/api/demo/trigger-crash`, {
    method: "POST",
    headers: rig.apiHeaders,
  });
  if (crash.status !== 202) fail(`trigger-crash answered ${crash.status}`);
  const { incidentId } = (await crash.json()) as { incidentId: string };
  await rig.waitForPage(
    "the cockpit with the fix",
    crashMark,
    (p) => p.screen === "cockpit" && has(p, "Fix #"),
  );
  const confirmMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm", confirmMark, (p) => p.screen === "accept_confirm");
  const holdMark = await rig.mark();
  await holdFor(rig, 2300);
  await rig.waitForPage("the watch after the merge", holdMark, (p) => p.screen === "watching");
  const board = parseServerMessage(
    await (
      await fetch(`${rig.serverUrl}/api/incidents/active`, { headers: rig.apiHeaders })
    ).json(),
  );
  const watched = board.ok && board.message.type === "BOARD" ? board.message.incidents : [];
  const stage = watched.find((i) => i.incidentId === incidentId)?.stage;
  const by = stage?.phase === "watching" ? stage.merged.acceptedBy : undefined;
  if (by?.name !== SIM_DEVICE_NAME || by.deviceId !== deviceId) {
    fail(`the merged fix was not stamped with the glasses: ${JSON.stringify(by)}`);
  }
  rig.pass(`${incidentId} merged with acceptedBy ${JSON.stringify(by)}`);

  // 4. A relaunch reconnects with the stored token, never showing a code.
  await rig.relaunchSimulator();
  await rig.waitForPage(
    "the board, online, after the relaunch",
    -1,
    (p) => p.screen !== "pair" && online(p),
  );
  const screens = new Set((await rig.pages(-1)).map((p) => p.screen));
  if (screens.has("pair")) fail("the relaunched plugin showed the pairing screen");
  rig.pass(`the relaunched plugin reconnected without pairing (screens: ${[...screens]})`);
  rig.pass(`saved ${await rig.screenshot("pair-3-relaunched")}`);

  // 5. A revoke closes the socket at once and the lens says why.
  const revokeMark = await rig.mark();
  rig.pass(`devices: ${await ownerScript(rig, "devices", ["revoke", deviceId])}`);
  const revoked = await rig.waitForPage(
    "the pairing screen with the revoke reason",
    revokeMark,
    (p) =>
      p.screen === "pair" &&
      has(p, "× The owner revoked these glasses.") &&
      codeOnPage(p.texts) !== undefined,
  );
  rig.pass(`the lens went back to pairing: ${JSON.stringify(revoked.texts[3])}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("pair-4-revoked")}`);

  // 6. The revoked token and the board it saw are gone: a relaunch starts at the code.
  await rig.relaunchSimulator();
  await rig.waitForPage("the pairing screen after the relaunch", -1, (p) => p.screen === "pair");
  const after = (await rig.pages(-1)).map((p) => p.screen);
  if (after.some((s) => s !== "pair")) fail(`the relaunch showed ${after} before pairing`);
  rig.pass("after the revoke, a relaunch shows only the pairing screen");
});
