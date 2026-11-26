import { CONNECTION_MARK } from "../src/screens/chrome";
import type { Snapshot } from "./hub";
import { type PageLine, runScenario } from "./rig";

const snapshot: Snapshot = {
  type: "STANDBY",
  serverTime: Date.now(),
  services: ["checkout-api", "auth-api", "worker"],
  recent: [
    {
      incidentId: "INC-203",
      service: "checkout-api",
      outcome: "resolved",
      closedAt: Date.now() - 50 * 60_000,
    },
    {
      incidentId: "INC-202",
      service: "auth-api",
      outcome: "escalated",
      closedAt: Date.now() - 190 * 60_000,
    },
    {
      incidentId: "INC-201",
      service: "worker",
      outcome: "resolved",
      closedAt: Date.now() - 300 * 60_000,
    },
  ],
};

const statusLine = (page: PageLine) => page.texts.at(-1) ?? "";
const showsServices = (page: PageLine) =>
  page.texts.some((t) => t.includes("checkout-api, auth-api, worker (0 active)"));

await runScenario("sim:standby", { snapshot }, async (rig) => {
  const start = await rig.mark();
  await rig.waitForPage(
    "standby with the hub's services and the online mark",
    start,
    (p) =>
      p.screen === "standby" && showsServices(p) && statusLine(p).endsWith(CONNECTION_MARK.online),
  );
  rig.pass(`standby shows the hub's services and "${CONNECTION_MARK.online}"`);
  rig.pass(`saved ${await rig.screenshot("standby-online")}`);

  const beforeTap = rig.hub.received.length;
  const tapMark = await rig.mark();
  await rig.input("click");
  await rig.waitFor("the hub to receive SYNC", () =>
    rig.hub.received.slice(beforeTap).some((m) => m.type === "SYNC"),
  );
  await rig.waitFor("a send-SYNC effect line", async () =>
    (await rig.effects(tapMark)).some(
      (e) => e.effect.type === "send" && JSON.stringify(e.effect.message) === '{"type":"SYNC"}',
    ),
  );
  rig.pass("click sent SYNC and the hub received it");

  const stopMark = await rig.mark();
  await rig.hub.stop();
  const offline = await rig.waitForPage("the offline mark after the hub stops", stopMark, (p) =>
    statusLine(p).endsWith(CONNECTION_MARK.offline),
  );
  if (!showsServices(offline)) throw new Error("offline page dropped the last known services");
  rig.pass(`hub stopped: page shows "${CONNECTION_MARK.offline}" and keeps the last services`);
  rig.pass(`saved ${await rig.screenshot("standby-offline")}`);

  const restartMark = await rig.mark();
  await rig.hub.start();
  await rig.waitForPage("the online mark after the hub restarts", restartMark, (p) =>
    statusLine(p).endsWith(CONNECTION_MARK.online),
  );
  rig.pass(`hub restarted: page shows "${CONNECTION_MARK.online}" again with no input`);
  rig.pass(`saved ${await rig.screenshot("standby-reconnected")}`);

  // The system panel sends FOREGROUND_ENTER, and the plugin hydrates over HTTP: a cross-origin GET
  // with the bearer header, so the WebView must pass the CORS preflight.
  const apiBefore = rig.hub.authorized.api;
  const panelMark = await rig.mark();
  await rig.input("context_menu");
  await rig.waitFor("an authorized GET /api/incidents/active", () =>
    rig.hub.authorized.api > apiBefore ? true : undefined,
  );
  const failed = (await rig.console(panelMark)).filter((e) => e.message.startsWith("[hydrate]"));
  if (failed.length > 0) throw new Error(`hydrate warned: ${failed[0]?.message}`);
  // A double click closes the panel without reaching the app.
  await rig.input("double_click");
  await new Promise((r) => setTimeout(r, 500));
  rig.pass("the system panel made the plugin hydrate with the HUD token over HTTP");

  const exitMark = await rig.mark();
  await rig.input("double_click");
  await rig.waitFor("the exit effect", async () =>
    (await rig.effects(exitMark)).some((e) => e.effect.type === "exit"),
  );
  rig.pass("double_click produced the exit effect");
  await new Promise((r) => setTimeout(r, 500));
  rig.pass(`saved ${await rig.screenshot("standby-exit")}`);
});
