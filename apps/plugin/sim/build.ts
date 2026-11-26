import { readFileSync } from "node:fs";
import { GLASS_HEIGHT, GLASS_WIDTH } from "@oncall-hud/protocol";
import { BODY_TOP, HINT_Y } from "../src/screens/chrome";
import { STANDBY } from "./fixtures";
import { decodePng, litPixels, type Rgba } from "./png";
import { type Rig, runScenario } from "./rig";

// The standby scenario against a production build served by `vite preview`. The build writes no
// "[page]" or "[effect]" lines, so every check reads the hub or the glasses screenshot.

const BODY = { x: 0, y: BODY_TOP, width: GLASS_WIDTH, height: HINT_Y - BODY_TOP };
// The connection mark at the right end of the hint line, right of the clock.
const MARK = { x: 515, y: HINT_Y, width: 560 - 515, height: GLASS_HEIGHT - HINT_Y };
const WHOLE = { x: 0, y: 0, width: GLASS_WIDTH, height: GLASS_HEIGHT };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(message: string): never {
  throw new Error(message);
}

async function capture(rig: Rig, name: string): Promise<Rgba> {
  return decodePng(readFileSync(await rig.screenshot(name)));
}

function sameInk(a: Rgba, b: Rgba, box: typeof MARK): boolean {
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
  const body = litPixels(online, BODY);
  if (body < 2000) fail(`the standby body is nearly empty (${body} lit pixels)`);
  rig.pass(`the production build connected to the hub and drew standby (${body} lit pixels)`);

  const before = rig.hub.received.length;
  await rig.input("click");
  await rig.waitFor("the hub to receive SYNC", () =>
    rig.hub.received.slice(before).some((m) => m.type === "SYNC"),
  );
  rig.pass("click sent SYNC and the hub received it");

  await rig.hub.stop();
  const offline = await rig.waitFor("the connection mark to change", async () => {
    const shot = await capture(rig, "build-standby-offline");
    return sameInk(shot, online, MARK) ? null : shot;
  });
  if (litPixels(offline, BODY) < 2000) fail("the offline page dropped the standby body");
  rig.pass("hub stopped: the connection mark changed and the standby body stayed");

  await rig.hub.start();
  await rig.waitFor("the plugin to reconnect", () => rig.hub.clients === 1, { timeoutMs: 20000 });
  await rig.waitFor("the online mark again", async () => {
    const shot = await capture(rig, "build-standby-reconnected");
    return sameInk(shot, online, MARK);
  });
  rig.pass(
    "hub restarted: the plugin reconnected and the mark matches the first online screenshot",
  );

  await rig.input("double_click");
  await rig.waitFor("the lens to clear", async () => {
    const lit = litPixels(await capture(rig, "build-standby-exit"), WHOLE);
    return lit === 0;
  });
  rig.pass("double_click shut the page down and the lens is empty");
});
