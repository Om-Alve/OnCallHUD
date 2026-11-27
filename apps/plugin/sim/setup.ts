import { readFileSync } from "node:fs";
import { GLASS_HEIGHT, GLASS_WIDTH } from "@oncall-hud/protocol";
import { STANDBY } from "./fixtures";
import { decodePng, litPixels } from "./png";
import { fail, type Rig, runScenario, SIM_DEVICE_NAME, sleep } from "./rig";

// The published build, which holds no server address: the lens sends the wearer to the phone, the
// address entered there leads to pairing, a relaunch remembers both, and forgetting the server
// returns to the start. A "#server=" link stands in for typing on the phone, which the simulator's
// automation cannot do. The build writes no "[page]" lines, so the checks read the hub and the
// screenshots.

const WHOLE = { x: 0, y: 0, width: GLASS_WIDTH, height: GLASS_HEIGHT };
/** Long enough for a plugin that knew a server to have asked it for a pairing code. */
const QUIET_MS = 3000;

async function lensInk(rig: Rig, name: string): Promise<number> {
  return litPixels(decodePng(readFileSync(await rig.screenshot(name))), WHOLE);
}

/** Checks that the plugin, with no server, draws the setup screen and asks the hub for nothing. */
async function waitsForAnAddress(rig: Rig, shot: string): Promise<void> {
  const requests = rig.hub.pairingsStarted;
  await rig.waitFor("the setup screen on the lens", async () => (await lensInk(rig, shot)) > 500);
  await sleep(QUIET_MS);
  if (rig.hub.pairingsStarted !== requests || rig.hub.clients !== 0) {
    fail("the plugin reached the hub before it was given the hub's address");
  }
}

const options = {
  snapshot: STANDBY,
  app: "published",
  pairing: "manual",
  path: "/#server=",
} as const;

await runScenario("sim:setup", options, async (rig) => {
  await waitsForAnAddress(rig, "setup-1-lens");
  rig.pass("with no server, the lens shows the setup screen and the hub hears nothing");
  rig.pass(`saved ${await rig.phoneScreenshot("setup-1-phone")} (the address form)`);

  await rig.relaunchSimulator(`/#server=${encodeURIComponent(rig.serverUrl)}`);
  const code = await rig.waitFor("a pairing code for the entered server", () =>
    rig.hub.pendingCodes().at(0),
  );
  rig.pass(`saved ${await rig.screenshot("setup-2-lens-pairing")}`);
  rig.pass(`saved ${await rig.phoneScreenshot("setup-2-phone-pairing")}`);
  rig.hub.approve(code, SIM_DEVICE_NAME);
  await rig.waitFor("the paired plugin's socket", () => rig.hub.clients === 1);
  rig.pass(`the entered address led to pairing (code ${code}) and the board`);
  // The WebView writes localStorage to disk a moment after setItem.
  await sleep(2000);
  rig.pass(`saved ${await rig.phoneScreenshot("setup-3-phone-paired")}`);

  const before = rig.hub.pairingsStarted;
  await rig.relaunchSimulator("/");
  await rig.waitFor("the relaunched plugin's socket", () => rig.hub.clients === 1, {
    timeoutMs: 20000,
  });
  if (rig.hub.pairingsStarted !== before) fail("the relaunched plugin paired again");
  rig.pass("a relaunch connects to the saved server with the saved token, without pairing");
  await sleep(2000);

  await rig.relaunchSimulator("/#server=");
  await waitsForAnAddress(rig, "setup-4-lens-forgotten");
  rig.pass("with the server forgotten, the lens is back on the setup screen");
});
