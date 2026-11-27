import { CONNECTION_MARK } from "../src/screens/chrome";
import { NOT_LIVE } from "../src/state";
import { board, FIX, incident, OTHERS, STANDBY, stages } from "./fixtures";
import { type PageLine, type Rig, runScenario } from "./rig";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hint = (page: PageLine) => page.texts.at(-1) ?? "";
const has = (page: PageLine, fragment: string) => page.texts.some((t) => t.includes(fragment));

function fail(message: string): never {
  throw new Error(message);
}

async function holdFor(rig: Rig, ms: number): Promise<void> {
  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(ms - (Date.now() - pressedAt));
  await rig.input("long_press_release");
}

const accepts = (rig: Rig, from: number) =>
  rig.hub.log.slice(from).filter((r) => r.message.type === "ACCEPT");

await runScenario("sim:restore", { snapshot: STANDBY }, async (rig) => {
  await rig.waitForPage(
    "standby online",
    -1,
    (p) => p.screen === "standby" && hint(p).endsWith(CONNECTION_MARK.online),
  );
  // Two incidents: the saved board brings back the inbox, not one card.
  const saved = board([incident(stages.ready), OTHERS.billing]);
  const inboxMark = await rig.mark();
  rig.hub.show(saved);
  await rig.waitForPage(
    "the live inbox",
    inboxMark,
    (p) => p.screen === "inbox" && hint(p).endsWith(CONNECTION_MARK.online),
  );
  // The persist effect runs right after the page; give setLocalStorage a moment to land.
  await sleep(500);
  const persisted = (await rig.effects(inboxMark)).filter((e) => e.effect.type === "persist");
  if (persisted.length === 0) fail("the board produced no persist effect");
  rig.pass(`the live inbox is on the lens and its board was persisted (${persisted.length})`);
  rig.pass(`saved ${await rig.screenshot("restore-1-live")}`);

  await rig.hub.stop();
  await rig.relaunchSimulator();
  rig.pass("stopped the hub, killed the simulator and launched it again on the same page");

  const restored = await rig.waitForPage(
    "the inbox restored from storage, marked offline",
    -1,
    (p) =>
      p.screen === "inbox" &&
      has(p, "INC-213 · billing-worker") &&
      has(p, "Retry charges twice on gateway timeout") &&
      hint(p).startsWith("Saved ") &&
      hint(p).endsWith(CONNECTION_MARK.offline),
  );
  const first = (await rig.pages(-1))[0];
  if (first?.screen !== "inbox")
    fail(`the first page after the relaunch was ${first?.screen}, not the inbox`);
  rig.pass(`the first page after the relaunch is the inbox: ${JSON.stringify(hint(restored))}`);
  const line = (await rig.console(-1)).find((e) => e.message.startsWith("[restore] {"));
  if (line === undefined) fail("no [restore] line after the relaunch");
  const { source } = JSON.parse(line.message.slice("[restore] ".length)) as { source: string };
  // The simulator keeps bridge storage only for the life of its process (docs/even-hub-notes.md).
  rig.pass(
    `restored from ${source === "bridge" ? "bridge.getLocalStorage" : "the WebView's localStorage"}`,
  );
  rig.pass(`saved ${await rig.screenshot("restore-2-restored-offline")}`);

  const cardMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage(
    "the saved cockpit of INC-212",
    cardMark,
    (p) => p.screen === "cockpit" && has(p, "PR #41 ·") && hint(p).startsWith("Saved "),
  );
  rig.pass("a tap on the saved inbox opened the saved cockpit");
  rig.pass(`saved ${await rig.screenshot("restore-3-restored-cockpit")}`);

  const confirmMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm", confirmMark, (p) => p.screen === "accept_confirm");
  const holdMark = await rig.mark();
  await holdFor(rig, 2300);
  await rig.waitForPage(
    "the not-live hint on the confirm",
    holdMark,
    (p) => p.screen === "accept_confirm" && hint(p).startsWith(`× ${NOT_LIVE}`),
  );
  await sleep(400);
  const sends = (await rig.effects(holdMark)).filter((e) => e.effect.type === "send");
  if (sends.length > 0) fail(`the offline hold produced ${JSON.stringify(sends)}`);
  const holding = (await rig.pages(holdMark)).filter((p) => has(p, "Holding…"));
  if (holding.length > 0) fail("the hold bar moved on a restored snapshot");
  const after = (await rig.pages(holdMark)).at(-1);
  if (after === undefined || !hint(after).startsWith(`× ${NOT_LIVE}`))
    fail(`after the release the hint is ${JSON.stringify(after && hint(after))}`);
  rig.pass("a 2.3 s hold on the restored confirm sent nothing and still says it is not live");
  rig.pass(`saved ${await rig.screenshot("restore-4-hold-refused")}`);

  const liveMark = await rig.mark();
  const beforeAccept = rig.hub.log.length;
  await rig.hub.start();
  await rig.waitForPage(
    "the confirm live again",
    liveMark,
    (p) =>
      p.screen === "accept_confirm" &&
      hint(p).endsWith(CONNECTION_MARK.online) &&
      !hint(p).startsWith("Saved") &&
      !hint(p).startsWith("×"),
  );
  rig.pass("the hub came back: the confirm is still open and the lens is live");
  rig.pass(`saved ${await rig.screenshot("restore-5-live-again")}`);

  const pressedAt = Date.now();
  await holdFor(rig, 2300);
  await rig.waitFor("ACCEPT at the hub", () => accepts(rig, beforeAccept).length === 1);
  await sleep(500);
  const sent = accepts(rig, beforeAccept);
  if (sent.length !== 1) fail(`expected one ACCEPT, the hub got ${sent.length}`);
  const message = JSON.stringify(sent[0]?.message);
  const expected = JSON.stringify({
    type: "ACCEPT",
    incidentId: "INC-212",
    proposal: "fix",
    headSha: FIX.pullRequest.headSha,
  });
  if (message !== expected) fail(`unexpected ${message}`);
  rig.pass(
    `a 2.3 s hold on the live confirm sent ${message}, ${(sent[0]?.at ?? 0) - pressedAt} ms after the press`,
  );
});
