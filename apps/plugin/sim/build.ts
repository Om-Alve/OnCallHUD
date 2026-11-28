import { readFileSync } from "node:fs";
import { GLASS_HEIGHT, GLASS_WIDTH } from "@oncall-hud/protocol";
import { STANDBY } from "./fixtures";
import { decodePng, litPixels, type Rgba } from "./png";
import { fail, type Rig, runScenario, sleep } from "./rig";

// The standby scenario against a production build served by `vite preview`. The build writes no
// "[page]" or "[effect]" lines, so every check reads the hub or the glasses screenshot.

// Standby is one line in the top corner.
const LINE = { x: 0, y: 0, width: GLASS_WIDTH, height: 40 };
const WHOLE = { x: 0, y: 0, width: GLASS_WIDTH, height: GLASS_HEIGHT };

async function capture(rig: Rig, name: string): Promise<Rgba> {
  return decodePng(readFileSync(await rig.screenshot(name)));
}

function sameInk(a: Rgba, b: Rgba, box: typeof LINE): boolean {
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const one = { x, y, width: 1, height: 1 };
      if (litPixels(a, one) !== litPixels(b, one)) return false;
    }
  }
  return true;
}

await runScenario("sim:build", { snapshot: STANDBY, app: "build" }, async (rig) => {
  await rig.waitFor("the plugin's socket at the hub", () => rig.hub.clients === 1, {
    timeoutMs: 20000,
  });
  await sleep(1000);
  const online = await capture(rig, "build-standby-online");
  const line = litPixels(online, LINE);
  if (line < 300) fail(`the standby line is nearly empty (${line} lit pixels)`);
  if (litPixels(online, WHOLE) !== line) fail("standby draws something below its one line");
  rig.pass(`the production build connected to the hub and drew standby (${line} lit pixels)`);

  const before = rig.hub.log.length;
  await rig.input("click");
  await rig.waitFor("the hub to receive SYNC", () =>
    rig.hub.log.slice(before).some((r) => r.message.type === "SYNC"),
  );
  rig.pass("click sent SYNC and the hub received it");

  await rig.hub.stop();
  const offline = await rig.waitFor("the standby line to change", async () => {
    const shot = await capture(rig, "build-standby-offline");
    return sameInk(shot, online, LINE) ? null : shot;
  });
  if (litPixels(offline, LINE) < 300) fail("the offline page dropped the standby line");
  rig.pass("hub stopped: the standby line changed to say so");

  await rig.hub.start();
  await rig.waitFor("the plugin to reconnect", () => rig.hub.clients === 1, { timeoutMs: 20000 });
  await rig.waitFor("the all-clear line again", async () => {
    const shot = await capture(rig, "build-standby-reconnected");
    return sameInk(shot, online, LINE);
  });
  rig.pass(
    "hub restarted: the plugin reconnected and the line matches the first online screenshot",
  );

  await rig.input("double_click");
  await rig.waitFor("the lens to clear", async () => {
    const lit = litPixels(await capture(rig, "build-standby-exit"), WHOLE);
    return lit === 0;
  });
  rig.pass("double_click shut the page down and the lens is empty");
});
