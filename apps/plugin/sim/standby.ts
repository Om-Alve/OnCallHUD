import { board, closed, stages } from "./fixtures";
import type { Snapshot } from "./hub";
import { has, hint, online, type PageLine, runScenario, sleep } from "./rig";

const snapshot: Snapshot = board([], {
  recent: [
    closed({ ...stages.resolved, resolvedAt: Date.now() - 50 * 60_000 }, "INC-203"),
    {
      ...closed({ ...stages.rejected, escalatedAt: Date.now() - 190 * 60_000 }, "INC-202"),
      service: "auth-api",
    },
    {
      ...closed({ ...stages.failed, failedAt: Date.now() - 300 * 60_000 }, "INC-201"),
      service: "worker",
    },
  ],
});

const allClear = (page: PageLine) => has(page, "● On call · 3 services · all clear");

await runScenario("sim:standby", { snapshot }, async (rig) => {
  const start = await rig.mark();
  const standby = await rig.waitForPage(
    "standby as one line that counts the hub's services",
    start,
    (p) => p.screen === "standby" && allClear(p) && online(p),
  );
  if (standby.texts.filter((t) => t.trim() !== "").length !== 1) {
    throw new Error(`standby shows more than its one line: ${JSON.stringify(standby.texts)}`);
  }
  rig.pass("standby is one line: on call, three services, all clear");
  rig.pass(`saved ${await rig.screenshot("standby-online")}`);

  const dark = (p: PageLine) => p.screen === "standby" && p.texts.every((t) => t.trim() === "");
  await rig.waitForPage("the lens going dark while all is clear", start, dark, {
    timeoutMs: 15_000,
  });
  rig.pass("after a few seconds standby draws nothing");
  rig.pass(`saved ${await rig.screenshot("standby-dark")}`);

  const beforeTap = rig.hub.log.length;
  const tapMark = await rig.mark();
  await rig.input("click");
  await rig.waitFor("the hub to receive SYNC", () =>
    rig.hub.log.slice(beforeTap).some((r) => r.message.type === "SYNC"),
  );
  await rig.waitFor("a send-SYNC effect line", async () =>
    (await rig.effects(tapMark)).some(
      (e) => e.effect.type === "send" && JSON.stringify(e.effect.message) === '{"type":"SYNC"}',
    ),
  );
  await rig.waitForPage("the line again after the tap", tapMark, allClear);
  rig.pass("click sent SYNC, the hub received it, and the line shows again");

  const stopMark = await rig.mark();
  await rig.hub.stop();
  const offline = await rig.waitForPage("the offline line after the hub stops", stopMark, (p) =>
    hint(p).startsWith("× On call · offline"),
  );
  rig.pass(`hub stopped: the line reads ${JSON.stringify(hint(offline))}`);
  rig.pass(`saved ${await rig.screenshot("standby-offline")}`);

  const restartMark = await rig.mark();
  await rig.hub.start();
  await rig.waitForPage("all clear again after the hub restarts", restartMark, allClear);
  rig.pass("hub restarted: the line reads all clear again with no input");
  rig.pass(`saved ${await rig.screenshot("standby-reconnected")}`);

  // The system panel sends FOREGROUND_ENTER, and the plugin hydrates over HTTP: a cross-origin GET
  // with the bearer header, so the WebView must pass the CORS preflight.
  const apiBefore = rig.hub.authorized.api;
  const panelMark = await rig.mark();
  await rig.input("context_menu");
  await rig.waitFor(
    "an authorized GET /api/incidents/active",
    () => rig.hub.authorized.api > apiBefore,
  );
  const failed = (await rig.console(panelMark)).filter((e) => e.message.startsWith("[hydrate]"));
  if (failed.length > 0) throw new Error(`hydrate warned: ${failed[0]?.message}`);
  // A double click closes the panel without reaching the app.
  await rig.input("double_click");
  await sleep(500);
  rig.pass("the system panel made the plugin hydrate with the HUD token over HTTP");

  const exitMark = await rig.mark();
  await rig.input("double_click");
  await rig.waitFor("the exit effect", async () =>
    (await rig.effects(exitMark)).some((e) => e.effect.type === "exit"),
  );
  rig.pass("double_click produced the exit effect");
  await sleep(500);
  rig.pass(`saved ${await rig.screenshot("standby-exit")}`);
});
