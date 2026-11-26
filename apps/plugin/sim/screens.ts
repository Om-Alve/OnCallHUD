import { readFileSync } from "node:fs";
import { GLASS_HEIGHT, HOLD_TO_ACCEPT_MS } from "@oncall-hud/protocol";
import { pcmLevel } from "../src/audio";
import { CONNECTION_MARK, FULL_WIDTH, HINT_Y, LEFT } from "../src/screens/chrome";
import { menuLine, SPARK } from "../src/screens/cockpit";
import {
  DIAGNOSIS,
  escalated,
  executing,
  failed,
  LONG_RUNBOOK,
  LONGEST_CAUSE,
  LONGEST_FIX,
  ready,
  readyTweaked,
  readyWithDetail,
  resolved,
  SERIES,
  STANDBY,
  triaging,
  tweaking,
  undoWindow,
  update,
  withoutRunbook,
  withRunbookChecked,
} from "./fixtures";
import { type Snapshot, voiceMs } from "./hub";
import { decodePng, firstInkRow, litPixels } from "./png";
import { type PageLine, type Rig, runScenario } from "./rig";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FULL_MENU = ["accept", "voice", "reject", "runbook"] as const;
const SERIES_AFTER_RESTART = [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42, 57];

function fail(message: string): never {
  throw new Error(message);
}

const has = (page: PageLine, fragment: string) => page.texts.some((t) => t.includes(fragment));
const hint = (page: PageLine) => page.texts.at(-1) ?? "";

// The hint line's caps start 6 px below its container; anything else means the simulator shifted it.
const HINT_INK_TOP = HINT_Y + 6;

async function shot(rig: Rig, name: string, what: string): Promise<string> {
  await sleep(250);
  const file = await rig.screenshot(`screens-${name}`);
  const image = decodePng(readFileSync(file));
  const top = firstInkRow(image, {
    x: LEFT,
    y: HINT_Y - 4,
    width: FULL_WIDTH,
    height: GLASS_HEIGHT - HINT_Y + 4,
  });
  if (top !== HINT_INK_TOP)
    fail(`${file}: the hint line starts at y ${top}, expected ${HINT_INK_TOP}`);
  rig.pass(`saved ${file} (${what})`);
  return file;
}

/** The sparkline box carries ink on the lens: it was drawn and not wiped by a rebuild. */
function sparklineVisible(file: string): number {
  const lit = litPixels(decodePng(readFileSync(file)), SPARK);
  if (lit < 1500) fail(`the sparkline is missing from ${file} (${lit} lit pixels in its box)`);
  return lit;
}

function sentSince(rig: Rig, from: number, type: string) {
  return rig.hub.log.slice(from).filter((r) => r.message.type === type);
}

async function show(
  rig: Rig,
  snapshot: Snapshot,
  screen: string,
  what: string,
  match: (p: PageLine) => boolean = () => true,
) {
  const mark = await rig.mark();
  rig.hub.show(snapshot);
  return rig.waitForPage(what, mark, (p) => p.screen === screen && match(p));
}

async function input(
  rig: Rig,
  action: Parameters<Rig["input"]>[0],
  screen: string,
  what: string,
  match: (p: PageLine) => boolean = () => true,
) {
  const mark = await rig.mark();
  await rig.input(action);
  return rig.waitForPage(what, mark, (p) => p.screen === screen && match(p));
}

const menuIs =
  (cursor: (typeof FULL_MENU)[number], menu: readonly (typeof FULL_MENU)[number][] = FULL_MENU) =>
  (p: PageLine) =>
    p.texts.includes(menuLine([...menu], cursor));

await runScenario("sim:screens", { snapshot: STANDBY }, async (rig) => {
  await rig.waitForPage(
    "standby online",
    -1,
    (p) => p.screen === "standby" && hint(p).endsWith(CONNECTION_MARK.online),
  );

  // 1. Diagnosing, one to three steps.
  for (const count of [1, 2, 3]) {
    const page = await show(
      rig,
      update(triaging(count)),
      "diagnosing",
      `diagnosing with ${count} steps`,
      (p) => (p.texts[3] ?? "").split("\n").length === count,
    );
    const marks = (page.texts[3] ?? "").split("\n");
    const expected = [...Array(count - 1).fill("√"), "▶"];
    if (marks.join("") !== expected.join(""))
      fail(`step marks ${JSON.stringify(marks)} != ${JSON.stringify(expected)}`);
    rig.pass(`diagnosing shows ${count} step(s) with marks ${marks.join(" ")}`);
    await shot(rig, `1-diagnosing-${count}`, `diagnosing, ${count} step(s)`);
  }

  // 2. Cockpit: an empty series first, then the full one, then cursor moves without a rebuild.
  await show(
    rig,
    update(ready({ errorRateSeries: [] })),
    "cockpit",
    "cockpit with an empty series",
    (p) => has(p, "loading the error rate"),
  );
  await shot(rig, "2-cockpit-empty-series", "cockpit before the error series arrives");
  const full = await show(rig, update(ready()), "cockpit", "cockpit with the full series", (p) =>
    has(p, "peak 42/min ▲ · "),
  );
  if (full.via !== "patch") fail(`the series update applied via ${full.via}, expected patch`);
  rig.pass("the series update patched the cockpit in place");
  sparklineVisible(await shot(rig, "2-cockpit", "cockpit with sparkline, cursor on ACCEPT"));
  // A minute after the burst the latest value is 0; the legend still leads with the peak.
  await show(
    rig,
    update(ready({ errorRateSeries: [...SERIES.slice(1), 0] })),
    "cockpit",
    "the cockpit after the burst",
    (p) => has(p, "peak 42/min · "),
  );
  sparklineVisible(await shot(rig, "2-cockpit-after-burst", "cockpit once the burst has passed"));
  await show(rig, update(ready()), "cockpit", "the cockpit with the full series again", (p) =>
    has(p, "peak 42/min ▲ · "),
  );

  const moves = await rig.mark();
  await input(rig, "down", "cockpit", "cursor on VOICE", menuIs("voice"));
  await input(rig, "down", "cockpit", "cursor on REJECT", menuIs("reject"));
  await input(rig, "down", "cockpit", "cursor on RUNBOOK", menuIs("runbook"));
  await input(rig, "up", "cockpit", "cursor back on REJECT", menuIs("reject"));
  const vias = (await rig.pages(moves)).map((p) => p.via);
  if (vias.some((v) => v !== "patch")) fail(`cursor moves applied via ${vias.join(", ")}`);
  rig.pass(
    `down ×3, up moved the cursor ACCEPT → VOICE → REJECT → RUNBOOK → REJECT, all via patch (${vias.length} pages)`,
  );
  const lit = sparklineVisible(
    await shot(rig, "2-cockpit-cursor-reject", "cockpit after the cursor moves, cursor on REJECT"),
  );
  rig.pass(`the sparkline is still on the lens after the moves (${lit} lit pixels)`);

  // 3. Accept: open the confirm, release early, then hold through the threshold.
  await input(rig, "up", "cockpit", "cursor on VOICE", menuIs("voice"));
  await input(rig, "up", "cockpit", "cursor on ACCEPT", menuIs("accept"));
  await input(rig, "click", "accept_confirm", "the accept confirm");
  await shot(rig, "3-accept-confirm", "accept confirm before the hold");
  const beforeHolds = rig.hub.log.length;

  const earlyMark = await rig.mark();
  await rig.input("long_press");
  await sleep(450);
  await shot(rig, "3-accept-holding", "accept confirm 0.5 s into a hold");
  await sleep(550 - 250);
  await rig.input("long_press_release");
  await rig.waitForPage(
    "the released-early hint",
    earlyMark,
    (p) => p.screen === "accept_confirm" && hint(p).startsWith("Released early"),
  );
  await sleep(400);
  if (sentSince(rig, beforeHolds, "ACCEPT_FIX").length > 0) fail("a 1.0 s hold sent ACCEPT_FIX");
  rig.pass("a 1.0 s hold sent nothing and shows the released-early hint");
  await shot(rig, "3-accept-released-early", "accept confirm after an early release");

  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(2300 - (Date.now() - pressedAt));
  await rig.input("long_press_release");
  const accepts = sentSince(rig, beforeHolds, "ACCEPT_FIX");
  if (accepts.length !== 1)
    fail(`expected one ACCEPT_FIX after the 2.3 s hold, got ${accepts.length}`);
  const after = (accepts[0]?.at ?? 0) - pressedAt;
  if (after < HOLD_TO_ACCEPT_MS || after > 2300)
    fail(`ACCEPT_FIX arrived ${after} ms after the press`);
  if (JSON.stringify(accepts[0]?.message) !== '{"type":"ACCEPT_FIX","incidentId":"INC-204"}')
    fail(`unexpected ${JSON.stringify(accepts[0]?.message)}`);
  rig.pass(`a 2.3 s hold sent exactly one ACCEPT_FIX, ${after} ms after the press`);
  await sleep(600);
  if (sentSince(rig, beforeHolds, "ACCEPT_FIX").length !== 1)
    fail("the release sent another ACCEPT_FIX");
  rig.pass("releasing after the threshold sent nothing more");
  await shot(rig, "3-accept-sent", "accept confirm after ACCEPT_FIX went out");

  // 4. Undo window: the countdown runs down, a tap sends UNDO_ACCEPT, the cockpit comes back.
  const undoMark = await rig.mark();
  const beforeUndo = rig.hub.log.length;
  rig.hub.show(update(undoWindow(Date.now() + 3000)));
  await rig.waitForPage(
    "the undo bar at 3",
    undoMark,
    (p) => p.screen === "undo" && has(p, "in 3…"),
  );
  await shot(rig, "4-undo-3", "undo bar, 3 seconds left");
  await rig.waitForPage(
    "the undo bar at 2",
    undoMark,
    (p) => p.screen === "undo" && has(p, "in 2…"),
  );
  await shot(rig, "4-undo-2", "undo bar, 2 seconds left");
  const counts = (await rig.pages(undoMark))
    .filter((p) => p.screen === "undo")
    .map((p) => Number(/in (\d)…/.exec(p.texts.join("\n"))?.[1]))
    .filter((n) => !Number.isNaN(n));
  if (counts.some((n, i) => i > 0 && n > (counts[i - 1] as number)))
    fail(`countdown went up: ${counts.join(",")}`);
  rig.pass(`the countdown decreased: ${[...new Set(counts)].join(" → ")}`);
  await rig.input("click");
  await rig.waitFor(
    "UNDO_ACCEPT at the hub",
    () => sentSince(rig, beforeUndo, "UNDO_ACCEPT").length === 1,
  );
  rig.pass("a tap on the undo bar sent UNDO_ACCEPT");
  await show(rig, update(ready()), "cockpit", "the cockpit after the undo", menuIs("accept"));
  rig.pass("the hub pushed ready and the cockpit is back");

  // 5. Undo window, executing, resolved, then SYNC back to standby.
  await show(rig, update(undoWindow(Date.now() + 3000)), "undo", "the undo bar");
  await show(rig, update(executing()), "merging", "the merging screen");
  await shot(rig, "5-merging", "merging PR #412");
  await show(rig, update(resolved()), "resolved", "the resolved screen", (p) =>
    has(p, "Resolved in 4 min 12 s"),
  );
  await shot(rig, "5-resolved", "resolved");
  const beforeSync = rig.hub.log.length;
  await rig.input("click");
  await rig.waitFor("SYNC at the hub", () => sentSince(rig, beforeSync, "SYNC").length === 1);
  rig.pass("a tap on resolved sent SYNC");
  await show(rig, STANDBY, "standby", "standby with INC-204", (p) => has(p, "INC-204"));
  rig.pass("the hub pushed STANDBY and standby shows INC-204 in the recent list");
  await shot(rig, "5-standby", "standby after the incident");

  // 6. Reject: open, back out, open again, confirm once.
  await show(rig, update(ready()), "cockpit", "a fresh cockpit", menuIs("accept"));
  const beforeReject = rig.hub.log.length;
  await input(rig, "down", "cockpit", "cursor on VOICE", menuIs("voice"));
  await input(rig, "down", "cockpit", "cursor on REJECT", menuIs("reject"));
  await input(rig, "click", "reject_confirm", "the reject confirm");
  await shot(rig, "6-reject-confirm", "reject confirm");
  await input(rig, "down", "cockpit", "scroll back to the cockpit", menuIs("reject"));
  await input(rig, "click", "reject_confirm", "the reject confirm again");
  await input(rig, "click", "reject_confirm", "the reject confirm after the tap", (p) =>
    hint(p).startsWith("Rejected"),
  );
  await sleep(400);
  const rejects = sentSince(rig, beforeReject, "REJECT_FIX");
  if (rejects.length !== 1) fail(`expected one REJECT_FIX, got ${rejects.length}`);
  rig.pass("the reject flow sent exactly one REJECT_FIX");
  await show(rig, update(escalated()), "escalated", "the escalated screen");
  await shot(rig, "6-escalated", "escalated");

  // 7. Runbook: check step 2, see it checked with the cursor in place, return to the cockpit cursor.
  await show(rig, update(ready()), "cockpit", "a fresh cockpit for the runbook", menuIs("accept"));
  await input(rig, "down", "cockpit", "cursor on VOICE", menuIs("voice"));
  await input(rig, "down", "cockpit", "cursor on REJECT", menuIs("reject"));
  await input(rig, "double_click", "runbook", "the runbook");
  await shot(rig, "7-runbook", "runbook, cursor on step 1");
  await input(rig, "down", "runbook", "cursor on step 2", (p) => (p.texts[3] ?? "") === "\n▶\n");
  const beforeCheck = rig.hub.log.length;
  await rig.input("click");
  await rig.waitFor(
    "RUNBOOK_STEP_CHECK at the hub",
    () => sentSince(rig, beforeCheck, "RUNBOOK_STEP_CHECK").length === 1,
  );
  const check = JSON.stringify(sentSince(rig, beforeCheck, "RUNBOOK_STEP_CHECK")[0]?.message);
  if (check !== '{"type":"RUNBOOK_STEP_CHECK","incidentId":"INC-204","stepIndex":1,"checked":true}')
    fail(`sent ${check}`);
  rig.pass(`a tap on step 2 sent ${check}`);
  await show(
    rig,
    update(withRunbookChecked([1])),
    "runbook",
    "step 2 checked",
    (p) => p.texts[4] === "□\n■\n□" && p.texts[3] === "\n▶\n",
  );
  rig.pass("the updated incident shows step 2 checked and the cursor still on step 2");
  await shot(rig, "7-runbook-checked", "runbook with step 2 checked");
  await input(
    rig,
    "double_click",
    "cockpit",
    "the cockpit with the cursor on REJECT",
    menuIs("reject"),
  );
  rig.pass("double tap returned to the cockpit with the cursor on REJECT");

  // 8. Variants.
  await show(
    rig,
    update(ready({ notice: "Merge failed: branch protection" })),
    "cockpit",
    "the cockpit with a notice",
    (p) => hint(p).includes("Merge failed: branch protection"),
  );
  await shot(rig, "8-cockpit-notice", "cockpit with a notice");
  await show(
    rig,
    update(withoutRunbook()),
    "cockpit",
    "the cockpit without a runbook",
    menuIs("reject", ["accept", "voice", "reject"]),
  );
  rig.pass("without a runbook the menu is ACCEPT, VOICE, REJECT, and the cursor stayed on REJECT");
  await shot(rig, "8-cockpit-no-runbook", "cockpit with a two-item menu");
  const longest = await show(
    rig,
    update(
      ready({
        diagnosis: {
          ...DIAGNOSIS,
          rootCauseOneLiner: LONGEST_CAUSE,
          proposedFixOneLiner: LONGEST_FIX,
        },
      }),
    ),
    "cockpit",
    "the cockpit with the longest lines",
    (p) => has(p, "(cart.ts)"),
  );
  rig.pass(`longest cause and fix render as ${JSON.stringify(longest.texts.slice(4, 6))}`);
  await shot(rig, "8-cockpit-longest", "cockpit with 38 and 42 character lines");
  await show(
    rig,
    update(ready({ diagnosis: { ...DIAGNOSIS, matchedRunbook: LONG_RUNBOOK } })),
    "cockpit",
    "the cockpit with a long runbook",
  );
  await input(rig, "double_click", "runbook", "the long runbook");
  for (let i = 0; i < 6; i++) await rig.input("down");
  await rig.waitForPage(
    "the long runbook scrolled to step 7",
    -1,
    (p) => p.screen === "runbook" && has(p, "7. Watch"),
  );
  await shot(rig, "8-runbook-long", "an 8-step runbook scrolled to step 7");
  await show(rig, update(tweaking()), "revising", "the revising screen");
  await shot(rig, "8-revising", "revising after a tweak");
  await show(rig, update(failed()), "failed", "the failed screen");
  await shot(rig, "8-failed", "the agent could not fix it");

  // 9. A snapshot for another phase closes the confirm mid-hold, and the hold never fires.
  await show(
    rig,
    update(ready()),
    "cockpit",
    "a fresh cockpit for the interrupted hold",
    menuIs("accept"),
  );
  await input(rig, "click", "accept_confirm", "the accept confirm");
  const beforeInterrupted = rig.hub.log.length;
  const heldAt = Date.now();
  await rig.input("long_press");
  await sleep(600);
  await show(rig, update(tweaking()), "revising", "the revising screen during the hold");
  await sleep(2500 - (Date.now() - heldAt));
  await rig.input("long_press_release");
  await sleep(400);
  if (sentSince(rig, beforeInterrupted, "ACCEPT_FIX").length > 0)
    fail("the interrupted hold sent ACCEPT_FIX");
  rig.pass("a phase change mid-hold closed the confirm and no ACCEPT_FIX was sent");

  // 10. The hub restarts under the cockpit; the cockpit comes back from the reconnect snapshot.
  await show(rig, update(ready()), "cockpit", "the cockpit before the restart", menuIs("accept"));
  const stopMark = await rig.mark();
  await rig.hub.stop();
  await rig.waitForPage(
    "the cockpit marked offline",
    stopMark,
    (p) => p.screen === "cockpit" && hint(p).endsWith(CONNECTION_MARK.offline),
  );
  await shot(rig, "10-cockpit-offline", "cockpit while the hub is down");
  rig.hub.setSnapshot(update(ready({ errorRateSeries: [...SERIES_AFTER_RESTART] })));
  const startMark = await rig.mark();
  await rig.hub.start();
  await rig.waitForPage(
    "the cockpit back online with the new series",
    startMark,
    (p) =>
      p.screen === "cockpit" && has(p, "peak 57/min ▲") && hint(p).endsWith(CONNECTION_MARK.online),
  );
  sparklineVisible(await shot(rig, "10-cockpit-reconnected", "cockpit after the hub restart"));
  rig.pass("after the restart the cockpit came back with the hub's snapshot and its sparkline");

  // 11. Voice: the menu item opens the idle screen; a hold on the cockpit records, a release sends.
  await show(rig, update(ready()), "cockpit", "a fresh cockpit for voice", menuIs("accept"));
  sparklineVisible(await shot(rig, "11-cockpit-menu", "cockpit with the four-item menu"));
  await input(rig, "down", "cockpit", "cursor on VOICE", menuIs("voice"));
  await input(rig, "click", "voice", "the idle voice screen", (p) => has(p, "Hold the ring"));
  await shot(rig, "11-voice-idle", "voice screen opened from the menu");
  await input(rig, "double_click", "cockpit", "back to the cockpit on VOICE", menuIs("voice"));
  await input(rig, "up", "cockpit", "cursor on ACCEPT", menuIs("accept"));

  const beforeVoice = rig.hub.log.length;
  const voiceMark = await rig.mark();
  const holdAt = Date.now();
  await rig.input("long_press");
  await rig.waitForPage(
    "the recording screen",
    voiceMark,
    (p) => p.screen === "voice" && has(p, "Listening"),
  );
  await sleep(900 - (Date.now() - holdAt));
  await shot(rig, "11-voice-recording", "voice screen while recording");
  await sleep(1500 - (Date.now() - holdAt));
  await rig.input("long_press_release");
  const heldMs = Date.now() - holdAt;
  await rig.waitForPage(
    "the sending screen",
    voiceMark,
    (p) => p.screen === "voice" && has(p, "Sending"),
  );
  await shot(rig, "11-voice-sending", "voice screen after the release");
  const elapsed = (await rig.pages(voiceMark))
    .filter((p) => p.screen === "voice")
    .map((p) => /Listening… (\d+\.\d) s/.exec(p.texts.join("\n"))?.[1])
    .filter((v): v is string => v !== undefined)
    .map(Number);
  const distinct = [...new Set(elapsed)];
  if (distinct.length < 5 || distinct.some((v, i) => i > 0 && v <= (distinct[i - 1] as number)))
    fail(`the elapsed time did not advance: ${distinct.join(", ")}`);
  rig.pass(`the voice screen counted ${distinct[0]} → ${distinct.at(-1)} s while recording`);

  const voices = await rig.waitFor(
    "VOICE_TWEAK at the hub",
    () => {
      const sent = sentSince(rig, beforeVoice, "VOICE_TWEAK");
      return sent.length > 0 ? sent : null;
    },
    { timeoutMs: 5000 },
  );
  await sleep(500);
  const allVoices = sentSince(rig, beforeVoice, "VOICE_TWEAK");
  if (allVoices.length !== 1) fail(`expected one VOICE_TWEAK, the hub got ${allVoices.length}`);
  const audioMs = voiceMs(voices[0]?.message ?? { type: "SYNC" });
  if (audioMs === 0)
    fail(
      "the VOICE_TWEAK carried no audio: the simulator sent no audio events. Check that macOS lets the simulator use the microphone (System Settings → Privacy & Security → Microphone), or set SIM_AUDIO_DEVICE.",
    );
  const voiceMessage = voices[0]?.message;
  const pcm =
    voiceMessage?.type === "VOICE_TWEAK" ? Buffer.from(voiceMessage.pcmBase64, "base64") : null;
  if (pcm === null) fail("the hub's VOICE_TWEAK vanished");
  // Audio events arrived, so the recording path works; silence only means the input is muted.
  if (pcm.every((b) => b === 0))
    console.log(
      "  warn the audio is all zeros: the input device delivers silence (a MacBook with its lid closed does, and so does a denied microphone permission). The level meter cannot move.",
    );
  // Measured against the plugin's own microphone window, not the rig's clock: the first chunk
  // arrives 200 to 300 ms after the microphone opens, later with a live microphone than a muted one.
  const micAt = async (effect: string) =>
    (await rig.console(voiceMark)).find((e) => e.message === `[effect] {"type":"${effect}"}`)?.ts;
  const [opened, closed] = [await micAt("mic_start"), await micAt("mic_stop")];
  if (opened === undefined || closed === undefined) fail("no mic_start and mic_stop in the log");
  const windowMs = closed - opened;
  if (audioMs > windowMs + 100 || audioMs < windowMs - 400)
    fail(`the VOICE_TWEAK holds ${audioMs} ms of audio for a ${windowMs} ms microphone window`);
  rig.pass(
    `a ${heldMs} ms hold (microphone open ${windowMs} ms) sent exactly one VOICE_TWEAK with ${audioMs} ms of 16 kHz PCM, input level ${pcmLevel(pcm)}`,
  );

  await show(rig, update(tweaking()), "revising", "the revising screen with the instruction", (p) =>
    has(p, "Also log a warning to Sentry before returning 400"),
  );
  await shot(rig, "11-voice-revising", "revising after the voice tweak");
  const tweaked = await show(
    rig,
    update(readyTweaked()),
    "cockpit",
    "the cockpit with the new fix line",
    (p) => has(p, "Log a warning to Sentry"),
  );
  rig.pass(
    `the cockpit shows the tweaked fix: ${JSON.stringify(tweaked.texts.find((t) => t.includes("Log a warning")))}`,
  );
  sparklineVisible(await shot(rig, "11-cockpit-tweaked", "cockpit after the tweak"));

  const beforeSlip = rig.hub.log.length;
  const slipMark = await rig.mark();
  const slipAt = Date.now();
  await rig.input("long_press");
  await sleep(200 - (Date.now() - slipAt));
  await rig.input("long_press_release");
  await rig.waitForPage(
    "the slip hint",
    slipMark,
    (p) => p.screen === "cockpit" && hint(p).startsWith("Too short"),
  );
  await sleep(1000);
  if (sentSince(rig, beforeSlip, "VOICE_TWEAK").length > 0)
    fail("a 0.2 s press sent a VOICE_TWEAK");
  rig.pass("a 0.2 s press sent nothing and the cockpit says it was too short");
  await shot(rig, "11-cockpit-slip", "cockpit after a 0.2 s press");

  // 12. PR detail: from the confirm, double tap to the diff, page forward and back, return, merge.
  await show(
    rig,
    update(readyWithDetail()),
    "cockpit",
    "a cockpit whose PR carries its diff",
    menuIs("accept"),
  );
  await input(rig, "click", "accept_confirm", "the accept confirm offering the PR", (p) =>
    hint(p).includes("2×TAP PR"),
  );
  const firstPage = await input(rig, "double_click", "pr_detail", "the PR screen, first page");
  // The gutter and the three diff columns sit between the rule and the hint.
  const diffOf = (p: PageLine) => p.texts.slice(3, 7).join("|");
  const pageOne = diffOf(firstPage);
  await shot(rig, "12-pr-detail", `PR screen, first page: ${firstPage.texts[0]}`);
  const secondPage = await input(
    rig,
    "down",
    "pr_detail",
    "the PR screen one page on",
    (p) => diffOf(p) !== pageOne,
  );
  await shot(rig, "12-pr-detail-scrolled", `PR screen after one scroll: ${secondPage.texts[0]}`);
  await input(
    rig,
    "up",
    "pr_detail",
    "the PR screen back on the first page",
    (p) => diffOf(p) === pageOne,
  );
  rig.pass(`the PR screen paged ${firstPage.texts[0]} → ${secondPage.texts[0]} and back`);
  const beforePrHold = rig.hub.log.length;
  await input(rig, "click", "accept_confirm", "the accept confirm after the PR screen", (p) =>
    hint(p).includes("2×TAP PR"),
  );
  const prHoldAt = Date.now();
  await rig.input("long_press");
  await sleep(2300 - (Date.now() - prHoldAt));
  await rig.input("long_press_release");
  await sleep(600);
  const prAccepts = sentSince(rig, beforePrHold, "ACCEPT_FIX");
  if (prAccepts.length !== 1)
    fail(`expected one ACCEPT_FIX after returning from the PR screen, got ${prAccepts.length}`);
  rig.pass(
    `after the PR screen a 2.3 s hold sent exactly one ACCEPT_FIX, ${(prAccepts[0]?.at ?? 0) - prHoldAt} ms after the press`,
  );
});
