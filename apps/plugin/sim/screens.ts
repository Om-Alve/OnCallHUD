import { readFileSync } from "node:fs";
import { GLASS_HEIGHT, HOLD_TO_ACCEPT_MS, type Incident, inbox } from "@oncall-hud/protocol";
import { pcmLevel } from "../src/audio";
import { CONNECTION_MARK, FULL_WIDTH, HINT_Y, LEFT } from "../src/screens/chrome";
import { SPARK } from "../src/screens/cockpit";
import {
  board,
  closed,
  diagnosing,
  FIX,
  FIX_TWEAKED,
  FIX_WITH_DETAIL,
  incident,
  LONG_RUNBOOK,
  LONGEST_CAUSE,
  LONGEST_FIX,
  OTHERS,
  REVERT,
  ROLLBACK,
  SERIES,
  STANDBY,
  SUSPECT,
  stages,
} from "./fixtures";
import type { Snapshot } from "./hub";
import { decodePng, firstInkRow, litPixels } from "./png";
import {
  ACCEPT_HOLD_MS,
  fail,
  has,
  hint,
  hold,
  type InputAction,
  online,
  type PageLine,
  type Rig,
  runScenario,
  sleep,
  title,
} from "./rig";

const SERIES_AFTER_RESTART = [...SERIES, 57];

// The cockpit's menu line, between the panel and the hint.
const cursorOn = (label: string) => (p: PageLine) => (p.texts[6] ?? "").includes(`▶ ${label}`);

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
  action: InputAction,
  screen: string,
  what: string,
  match: (p: PageLine) => boolean = () => true,
) {
  const mark = await rig.mark();
  await rig.input(action);
  return rig.waitForPage(what, mark, (p) => p.screen === screen && match(p));
}

/** Holds 2.3 s on the confirm and checks that exactly one ACCEPT for `proposal` went out. */
async function acceptHold(rig: Rig, proposal: string, headSha: string): Promise<void> {
  // A screenshot just before can hold up the simulator's input for a few hundred ms.
  await sleep(400);
  const before = rig.hub.log.length;
  const { pressedAt } = await hold(rig, ACCEPT_HOLD_MS);
  await sleep(600);
  const accepts = rig.hub.sentSince(before, "ACCEPT");
  if (accepts.length !== 1) fail(`expected one ACCEPT after a 2.3 s hold, got ${accepts.length}`);
  const after = (accepts[0]?.at ?? 0) - pressedAt;
  // Never before 2 s. The simulator sometimes hands the press to the plugin a few hundred ms late,
  // and then the plugin's 2 s end after the rig's 2.3 s release was posted.
  if (after < HOLD_TO_ACCEPT_MS || after > 2800) fail(`ACCEPT arrived ${after} ms after the press`);
  const expected = JSON.stringify({ type: "ACCEPT", incidentId: "INC-212", proposal, headSha });
  if (JSON.stringify(accepts[0]?.message) !== expected)
    fail(`unexpected ${JSON.stringify(accepts[0]?.message)}`);
  rig.pass(`a 2.3 s hold sent exactly one ${expected}, ${after} ms after the press`);
}

const ready = incident(stages.ready);
const readyTwo = incident(stages.readyTwo);
// A second incident whose revert is still being made, in a service of its own.
const ORDERS = incident(
  {
    ...stages.readyTwo,
    rootCause: "Order total skips the gift card",
    revert: { status: "preparing", commit: SUSPECT },
  },
  {
    incidentId: "INC-219",
    service: "orders-api",
    issues: [
      {
        ...(ready.issues[0] as Incident["issues"][number]),
        issueId: "7867364205",
        title: "AssertionError: total 4999 != charged 2499",
        culprit: "POST /orders",
      },
    ],
    errorRateSeries: [1, 4, 12],
  },
);

await runScenario("sim:screens", { snapshot: STANDBY }, async (rig) => {
  await rig.waitForPage("standby online", -1, (p) => p.screen === "standby" && online(p));
  await shot(rig, "0-standby", "standby with the recent list");

  // 1. An alert on an empty board brings up its card: diagnosing, one to three steps.
  for (const count of [1, 2, 3]) {
    const page = await show(
      rig,
      board([diagnosing(count)]),
      "diagnosing",
      `diagnosing with ${count} steps`,
      (p) => (p.texts[3] ?? "").split("\n").length === count,
    );
    const marks = (page.texts[3] ?? "").split("\n");
    const expected = [...Array(count - 1).fill("√"), "▶"];
    if (marks.join("") !== expected.join(""))
      fail(`step marks ${JSON.stringify(marks)} != ${JSON.stringify(expected)}`);
    rig.pass(`diagnosing shows ${count} step(s) with marks ${marks.join(" ")}`);
  }
  await shot(rig, "1-diagnosing", "diagnosing, three steps");

  // 2. The cockpit with one proposal; cursor moves patch it in place.
  await show(
    rig,
    board([incident(stages.ready, { errorRateSeries: [] })]),
    "cockpit",
    "cockpit with an empty series",
    (p) => has(p, "loading the error rate"),
  );
  const full = await show(rig, board([ready]), "cockpit", "cockpit with the full series", (p) =>
    has(p, "peak 42/min ▲ · "),
  );
  if (full.via !== "patch") fail(`the series update applied via ${full.via}, expected patch`);
  sparklineVisible(await shot(rig, "2-cockpit", "cockpit, one proposal, cursor on ACCEPT"));
  const moves = await rig.mark();
  await input(rig, "down", "cockpit", "cursor on VOICE", cursorOn("VOICE"));
  await input(rig, "down", "cockpit", "cursor on REJECT", cursorOn("REJECT"));
  await input(rig, "down", "cockpit", "cursor on RUNBOOK", cursorOn("RUNBOOK"));
  await input(rig, "up", "cockpit", "cursor back on REJECT", cursorOn("REJECT"));
  const vias = (await rig.pages(moves)).map((p) => p.via);
  if (vias.some((v) => v !== "patch")) fail(`cursor moves applied via ${vias.join(", ")}`);
  rig.pass(`cursor moves ACCEPT → VOICE → REJECT → RUNBOOK → REJECT, all via patch`);
  await input(rig, "up", "cockpit", "cursor on VOICE", cursorOn("VOICE"));
  await input(rig, "up", "cockpit", "cursor on ACCEPT", cursorOn("ACCEPT"));

  // 3. A second alert never takes the screen: the confirm stays, the title gains a count, and a
  // hold that spans the alert still sends one ACCEPT.
  await input(rig, "click", "accept_confirm", "the accept confirm");
  const alertMark = await rig.mark();
  const before = rig.hub.log.length;
  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(700);
  rig.hub.show(board([ready, OTHERS.search]));
  const counted = await rig.waitForPage(
    "the confirm with +1 NEW",
    alertMark,
    (p) => p.screen === "accept_confirm" && title(p).endsWith("+1 NEW"),
  );
  if (counted.via !== "patch") fail(`the new alert applied via ${counted.via}`);
  await sleep(2300 - (Date.now() - pressedAt));
  await rig.input("long_press_release");
  await sleep(600);
  const spanned = rig.hub.sentSince(before, "ACCEPT");
  if (spanned.length !== 1) fail(`the hold across the alert sent ${spanned.length} ACCEPTs`);
  if ((await rig.pages(alertMark)).some((p) => p.screen !== "accept_confirm"))
    fail("the new alert moved the lens off the confirm");
  rig.pass("a new alert mid-hold changed only the title count; the hold sent one ACCEPT");
  await shot(rig, "3-accept-sent-new-alert", "accept confirm after the hold, +1 NEW in the title");
  await input(rig, "click", "cockpit", "back on the cockpit");

  // 4. The cockpit with two proposals: the panel shows the one under the cursor.
  const twoBoard = board([readyTwo, OTHERS.search]);
  await show(rig, twoBoard, "cockpit", "the cockpit with FIX and REVERT", cursorOn("FIX"));
  sparklineVisible(await shot(rig, "4-cockpit-two-fix", "two proposals, cursor on FIX"));
  const revertPage = await input(rig, "down", "cockpit", "cursor on REVERT", (p) =>
    has(p, "Revert #42 · 17/17 √"),
  );
  if (revertPage.via !== "patch") fail(`the panel change applied via ${revertPage.via}`);
  sparklineVisible(await shot(rig, "4-cockpit-two-revert", "two proposals, cursor on REVERT"));

  // 5. Accept the revert: release early first, then hold through the threshold.
  await input(rig, "click", "accept_confirm", "the revert confirm", (p) =>
    title(p).startsWith("CONFIRM REVERT · PR #42"),
  );
  await shot(rig, "5-accept-revert", "confirm for the revert, naming the test command");
  const early = rig.hub.log.length;
  const earlyMark = await rig.mark();
  await rig.input("long_press");
  await sleep(450);
  await shot(rig, "5-accept-holding", "revert confirm 0.5 s into a hold");
  await sleep(300);
  await rig.input("long_press_release");
  await rig.waitForPage("the released-early hint", earlyMark, (p) =>
    hint(p).startsWith("Released early"),
  );
  if (rig.hub.sentSince(early, "ACCEPT").length > 0) fail("a 1 s hold sent ACCEPT");
  rig.pass("a 1 s hold sent nothing and says it was released early");
  await acceptHold(rig, "revert", REVERT.pullRequest.headSha);

  // 6. The undo window for the revert: the countdown runs down and a tap undoes.
  const undoMark = await rig.mark();
  const beforeUndo = rig.hub.log.length;
  rig.hub.show(
    board([
      incident({
        phase: "undo_window",
        accepted: { kind: "revert", before: stages.readyTwo },
        undoDeadline: Date.now() + 3000,
      }),
      OTHERS.search,
    ]),
  );
  await rig.waitForPage("the undo bar at 3", undoMark, (p) =>
    has(p, "Merging revert PR #42 in 3…"),
  );
  await shot(rig, "6-undo-3", "undo bar for the revert, 3 s left");
  await rig.waitForPage("the undo bar at 2", undoMark, (p) => has(p, "in 2…"));
  await rig.input("click");
  await rig.waitFor(
    "UNDO_ACCEPT at the hub",
    () => rig.hub.sentSince(beforeUndo, "UNDO_ACCEPT").length === 1,
  );
  rig.pass("a tap on the undo bar sent UNDO_ACCEPT");

  // 7. Re-testing: the reason is on the card before a tap, and a tap is refused with it.
  const retesting = incident({
    ...stages.readyTwo,
    fix: { status: "retesting", proposal: FIX, mergedBy: "INC-207" },
  });
  await show(rig, board([retesting, OTHERS.search]), "cockpit", "the re-testing cockpit", (p) =>
    hint(p).startsWith("▲ Re-testing: INC-207 merged first"),
  );
  await shot(rig, "7-retesting", "fix re-testing after INC-207 merged");
  const beforeRefused = rig.hub.log.length;
  await input(rig, "click", "cockpit", "the refused accept", (p) =>
    hint(p).startsWith("× Re-testing: INC-207 merged first"),
  );
  await sleep(300);
  if (rig.hub.log.length !== beforeRefused) fail("the refused accept sent something");
  rig.pass("a tap on a re-testing FIX stayed on the cockpit, said why, and sent nothing");
  await shot(rig, "7-accept-refused", "accept refused with the protocol's reason");

  // 8. A re-test that starts mid-hold closes the confirm; the hold never fires.
  // The card changed, so the refusal no longer holds and leaves the hint on its own.
  await show(
    rig,
    board([readyTwo, OTHERS.search]),
    "cockpit",
    "both proposals tested again",
    (p) => has(p, "Fix #41 · 18/18 √") && hint(p).startsWith("HOLD speak"),
  );
  await input(rig, "click", "accept_confirm", "the fix confirm");
  const beforeInterrupted = rig.hub.log.length;
  const heldAt = Date.now();
  await rig.input("long_press");
  await sleep(600);
  await show(
    rig,
    board([retesting, OTHERS.search]),
    "cockpit",
    "the cockpit after the re-test started",
    (p) => hint(p).startsWith("× Re-testing"),
  );
  await sleep(2500 - (Date.now() - heldAt));
  await rig.input("long_press_release");
  await sleep(400);
  if (rig.hub.sentSince(beforeInterrupted, "ACCEPT").length > 0)
    fail("the interrupted hold sent ACCEPT");
  rig.pass("a re-test mid-hold closed the confirm with its reason and no ACCEPT was sent");

  // 9. The inbox: double tap from the card, move, open a queued card, come back.
  const inboxPage = await input(rig, "double_click", "inbox", "the inbox", (p) =>
    title(p).startsWith("INBOX · 2 OPEN"),
  );
  rig.pass(`double tap opened ${JSON.stringify(inboxPage.texts.slice(3, -1))}`);
  await shot(rig, "9-inbox-two", "inbox with two incidents");
  await input(rig, "down", "inbox", "cursor on INC-216", (p) =>
    (p.texts[4] ?? "").startsWith("▶ P1  INC-216 · search-api"),
  );
  await input(rig, "click", "queued", "the queued card", (p) => has(p, "Waiting for a free agent"));
  await shot(rig, "9-queued", "queued card, waiting for an agent");
  await input(rig, "click", "inbox", "back to the inbox");
  await input(rig, "up", "inbox", "cursor on INC-212");
  const back = await input(rig, "click", "cockpit", "INC-212 again", cursorOn("FIX"));
  if (title(back).includes("NEW")) fail(`the title still says NEW after the inbox: ${title(back)}`);
  rig.pass(`back on INC-212, the title reads ${JSON.stringify(title(back))}`);

  // 10. A busy inbox in the server's order, from the six incidents of the golden board's shape.
  const busy = inbox([
    incident(stages.readyTwo, {
      issues: [
        ...ready.issues,
        { ...(ready.issues[0] as Incident["issues"][number]), issueId: "2" },
      ],
      errorRateSeries: [0, 3, 18, 42, 61, 58],
    }),
    ORDERS,
    OTHERS.billing,
    OTHERS.cart,
    OTHERS.diagnosing,
    OTHERS.search,
    OTHERS.watching,
  ]);
  await input(rig, "double_click", "inbox", "the inbox again");
  const busyPage = await show(rig, board(busy), "inbox", "the busy inbox", (p) =>
    /^INBOX · 7 OPEN · 3 NEED YOU {2,}▼ 4 below$/.test(title(p)),
  );
  const firstRows = busyPage.texts.slice(3, -1);
  if (
    firstRows.length !== 3 ||
    !firstRows[0]?.startsWith("▶ P1  INC-212 · checkout-api ×2") ||
    !firstRows[1]?.includes("INC-219 · orders-api") ||
    !firstRows[1]?.includes("Order total skips the gift card")
  )
    fail(`the busy inbox's first page ${JSON.stringify(firstRows)}`);
  rig.pass(`the busy inbox shows three rows and four below: ${JSON.stringify(firstRows)}`);
  await shot(rig, "10-inbox-busy", "inbox with seven incidents, cursor on the first");
  for (let i = 0; i < 6; i++) await rig.input("down");
  const scrolled = await rig.waitForPage(
    "the inbox scrolled to the seventh row",
    -1,
    (p) =>
      p.screen === "inbox" &&
      (p.texts.at(-2) ?? "").startsWith("▶ P1  INC-218") &&
      / {2,}▲ 4 above$/.test(title(p)),
  );
  rig.pass(`the last page: ${JSON.stringify(scrolled.texts.slice(3, -1))}`);
  await shot(rig, "10-inbox-scrolled", "inbox scrolled to the last row");
  for (let i = 0; i < 6; i++) await rig.input("up");
  await input(rig, "click", "cockpit", "INC-212 from the busy inbox", (p) => has(p, "2 errors"));

  // 11. Watching, then errors continue: the rollback is one confirm and one hold away.
  const others = [OTHERS.search, OTHERS.billing];
  await show(
    rig,
    board([incident({ ...stages.watching, watchUntil: Date.now() + 192_000 }), ...others]),
    "watching",
    "the watch",
    (p) => has(p, "No errors since the merge"),
  );
  sparklineVisible(await shot(rig, "11-watching", "watching after the merge"));
  await show(
    rig,
    board([
      incident({ ...stages.watching, eventsSinceMerge: 4, watchUntil: Date.now() + 250_000 }),
      ...others,
    ]),
    "watching",
    "the watch with early errors",
    (p) => has(p, "not deployed yet?"),
  );
  await shot(rig, "11-watching-grace", "watching with errors in the grace period");
  await show(
    rig,
    board([incident({ ...stages.regressed, rollback: { status: "preparing" } }), ...others]),
    "regressed",
    "the regression while the rollback is prepared",
    (p) => has(p, "Rollback · preparing…"),
  );
  await shot(rig, "11-regressed-preparing", "errors back, rollback preparing");
  await input(rig, "click", "regressed", "the refused rollback", (p) =>
    hint(p).startsWith("× Still preparing and testing"),
  );
  await show(
    rig,
    board([incident(stages.regressed), ...others]),
    "regressed",
    "the rollback ready",
    (p) => has(p, "Rollback #44 · 18/18 √"),
  );
  sparklineVisible(await shot(rig, "11-regressed", "errors back, rollback ready"));
  await input(rig, "click", "accept_confirm", "the rollback confirm", (p) =>
    title(p).startsWith("CONFIRM ROLLBACK · PR #44"),
  );
  await shot(rig, "11-accept-rollback", "confirm for the rollback");
  await acceptHold(rig, "rollback", ROLLBACK.pullRequest.headSha);
  await input(rig, "click", "regressed", "back on the regression");
  await input(rig, "down", "regressed", "cursor on KEEP", cursorOn("KEEP"));
  await input(rig, "click", "keep_confirm", "the keep confirm");
  await shot(rig, "11-keep-confirm", "keep the merge and page");
  const beforeKeep = rig.hub.log.length;
  await input(rig, "click", "keep_confirm", "kept", (p) => hint(p).startsWith("Kept"));
  await sleep(300);
  if (rig.hub.sentSince(beforeKeep, "REJECT").length !== 1) fail("KEEP did not send one REJECT");
  rig.pass("tap on the keep confirm sent one REJECT");

  // 12. Closed cards, each drawn from the stage in recent, until a tap.
  const watching212 = incident({ ...stages.watching, watchUntil: Date.now() + 300_000 });
  await show(rig, board([watching212, ...others]), "watching", "a watch to close");
  const closedCards = [
    ["resolved", stages.resolved, "√ Fix PR #41 merged · no errors for 5 min"],
    ["escalated", stages.kept, "× Errors continued · PR #41 kept on main"],
    ["rolled_back", stages.rolledBack, "× Errors continued · PR #41 rolled back"],
  ] as const;
  for (const [screen, stage, headline] of closedCards) {
    await show(rig, board(others, { recent: [closed(stage)] }), screen, `the ${screen} card`, (p) =>
      has(p, headline),
    );
    await shot(rig, `12-${screen}`, `${screen} card`);
    await input(rig, "click", "inbox", `the inbox after the ${screen} card`);
    await show(rig, board([watching212, ...others]), "inbox", "INC-212 watching again");
    await input(rig, "click", "watching", "INC-212 from the inbox");
  }
  await input(rig, "click", "inbox", "the inbox from the watch");
  await input(rig, "down", "inbox", "cursor on INC-216");
  await input(rig, "click", "queued", "INC-216");
  await show(
    rig,
    board([OTHERS.billing], { recent: [closed(stages.failed, "INC-216")] }),
    "failed",
    "the failed card",
    (p) => has(p, "Tests still fail"),
  );
  await shot(rig, "12-failed", "failed card with the agent's reason");
  await input(rig, "click", "inbox", "the inbox with the last open incident");

  // 13. Reject both PRs from the cockpit with two proposals.
  await show(
    rig,
    board([readyTwo]),
    "cockpit",
    "a new incident alone brings up its card",
    cursorOn("FIX"),
  );
  await input(rig, "down", "cockpit", "REVERT", cursorOn("REVERT"));
  await input(rig, "down", "cockpit", "VOICE", cursorOn("VOICE"));
  await input(rig, "down", "cockpit", "REJECT", cursorOn("REJECT"));
  await input(rig, "click", "reject_confirm", "the reject confirm", (p) =>
    has(p, "Close PR #41 and #42 with a rejection note"),
  );
  await shot(rig, "13-reject-confirm", "reject both PRs");
  const beforeReject = rig.hub.log.length;
  await input(rig, "click", "reject_confirm", "rejected", (p) => hint(p).startsWith("Rejected"));
  await sleep(300);
  if (rig.hub.sentSince(beforeReject, "REJECT").length !== 1) fail("expected one REJECT");
  rig.pass("the reject confirm sent exactly one REJECT");
  await show(
    rig,
    board([], { recent: [closed(stages.rejected)] }),
    "escalated",
    "the escalated card",
  );
  await shot(rig, "13-escalated", "escalated after the reject");
  await input(rig, "click", "standby", "standby after the last card");

  // 14. Runbook from the menu: check step 2.
  await show(rig, board([ready]), "cockpit", "a fresh cockpit for the runbook", cursorOn("ACCEPT"));
  for (let i = 0; i < 3; i++) await rig.input("down");
  await rig.waitForPage(
    "cursor on RUNBOOK",
    -1,
    (p) => p.screen === "cockpit" && cursorOn("RUNBOOK")(p),
  );
  await input(rig, "click", "runbook", "the runbook");
  await input(rig, "down", "runbook", "cursor on step 2", (p) => (p.texts[3] ?? "") === "\n▶\n");
  const beforeCheck = rig.hub.log.length;
  await rig.input("click");
  await rig.waitFor(
    "RUNBOOK_STEP_CHECK at the hub",
    () => rig.hub.sentSince(beforeCheck, "RUNBOOK_STEP_CHECK").length === 1,
  );
  const check = JSON.stringify(rig.hub.sentSince(beforeCheck, "RUNBOOK_STEP_CHECK")[0]?.message);
  if (check !== '{"type":"RUNBOOK_STEP_CHECK","incidentId":"INC-212","stepIndex":1,"checked":true}')
    fail(`sent ${check}`);
  rig.pass(`a tap on step 2 sent ${check}`);
  await shot(rig, "14-runbook", "runbook, cursor on step 2");
  await input(
    rig,
    "double_click",
    "cockpit",
    "back to the cockpit on RUNBOOK",
    cursorOn("RUNBOOK"),
  );
  // The cockpit does not draw the runbook, so this board changes nothing on the lens.
  rig.hub.show(board([incident(stages.ready, { runbook: LONG_RUNBOOK })]));
  await sleep(400);
  await input(rig, "click", "runbook", "the long runbook");
  for (let i = 0; i < 6; i++) await rig.input("down");
  await rig.waitForPage(
    "the long runbook at step 7",
    -1,
    (p) => p.screen === "runbook" && has(p, "7. Watch"),
  );
  await shot(rig, "14-runbook-long", "an 8-step runbook scrolled to step 7");
  await input(rig, "double_click", "cockpit", "back to the cockpit");

  // 15. Variants: a notice, the longest lines, no runbook.
  await show(
    rig,
    board([incident({ ...stages.ready, notice: "Merge failed: branch protection" })]),
    "cockpit",
    "a notice",
    (p) => hint(p).includes("Merge failed: branch protection"),
  );
  await shot(rig, "15-cockpit-notice", "cockpit with a notice");
  await show(
    rig,
    board([
      incident({
        ...stages.ready,
        rootCause: LONGEST_CAUSE,
        fix: { status: "tested", proposal: { ...FIX, summary: LONGEST_FIX } },
      }),
    ]),
    "cockpit",
    "the longest lines",
    (p) => has(p, "(cart.ts)"),
  );
  await shot(rig, "15-cockpit-longest", "cockpit with 38 and 42 character lines");
  await show(
    rig,
    board([{ ...ready, runbook: undefined }]),
    "cockpit",
    "no runbook",
    (p) => !(p.texts[6] ?? "").includes("RUNBOOK"),
  );

  // 16. Voice: from the menu, then hold on the cockpit; the lens shows the words it gets back and
  // sends them on a tap; the board then shows the revision.
  await show(rig, board([ready]), "cockpit", "a fresh cockpit for voice", cursorOn("ACCEPT"));
  await input(rig, "down", "cockpit", "cursor on VOICE", cursorOn("VOICE"));
  await input(rig, "click", "voice", "the idle voice screen", (p) => has(p, "Hold the ring"));
  await shot(rig, "16-voice-idle", "voice screen opened from the menu");
  await input(rig, "double_click", "cockpit", "back on VOICE", cursorOn("VOICE"));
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
  await shot(rig, "16-voice-recording", "voice screen while recording");
  await sleep(1500 - (Date.now() - holdAt));
  await rig.input("long_press_release");
  await rig.waitForPage(
    "the sending screen",
    voiceMark,
    (p) => p.screen === "voice" && has(p, "Sending"),
  );
  await shot(rig, "16-voice-sending", "voice screen after the release");
  const voices = await rig.waitFor(
    "VOICE_TWEAK at the hub",
    () => {
      const sent = rig.hub.sentSince(beforeVoice, "VOICE_TWEAK");
      return sent.length > 0 ? sent : null;
    },
    { timeoutMs: 5000 },
  );
  await sleep(500);
  if (rig.hub.sentSince(beforeVoice, "VOICE_TWEAK").length !== 1) fail("expected one VOICE_TWEAK");
  const voiceMessage = voices[0]?.message;
  if (voiceMessage?.type !== "VOICE_TWEAK") fail("the hub's VOICE_TWEAK vanished");
  const pcm = Buffer.from(voiceMessage.pcmBase64, "base64");
  const audioMs = pcm.length / 32;
  if (audioMs === 0)
    fail(
      "the VOICE_TWEAK carried no audio: the simulator sent no audio events. Check that macOS lets the simulator use the microphone, or set SIM_AUDIO_DEVICE.",
    );
  if (pcm.every((b) => b === 0))
    console.log("  warn the audio is all zeros: the input device delivers silence.");
  rig.pass(
    `one VOICE_TWEAK for INC-212 with ${audioMs} ms of 16 kHz PCM, input level ${pcmLevel(pcm)}`,
  );
  const spoken = "Also log a warning before returning 400";
  const reviewMark = await rig.mark();
  rig.hub.answer({
    type: "TRANSCRIPT",
    incidentId: voiceMessage.incidentId,
    take: voiceMessage.take,
    transcript: spoken,
  });
  await rig.waitForPage(
    "the review screen",
    reviewMark,
    (p) => p.screen === "voice" && has(p, "Heard") && has(p, `"${spoken}"`),
  );
  await shot(rig, "16-voice-review", "voice screen with the words to confirm");
  await sleep(500);
  if (rig.hub.sentSince(beforeVoice, "TWEAK_TEXT").length !== 0)
    fail("the lens sent the words before the tap");
  await input(rig, "click", "voice", "the words going to Claude", (p) =>
    has(p, "Sending to Claude"),
  );
  const tweaks = await rig.waitFor(
    "TWEAK_TEXT at the hub",
    () => {
      const sent = rig.hub.sentSince(beforeVoice, "TWEAK_TEXT");
      return sent.length > 0 ? sent : null;
    },
    { timeoutMs: 5000 },
  );
  const tweak = tweaks[0]?.message;
  if (tweaks.length !== 1 || tweak?.type !== "TWEAK_TEXT") fail("expected one TWEAK_TEXT");
  if (tweak.instruction !== spoken || tweak.via !== "voice")
    fail(`the TWEAK_TEXT is not the reviewed words by voice: ${JSON.stringify(tweak)}`);
  rig.pass("the tap sent the reviewed words as one TWEAK_TEXT via voice");
  await show(
    rig,
    board([
      incident({
        ...stages.ready,
        fix: {
          status: "revising",
          proposal: FIX,
          instruction: spoken,
          via: "voice",
        },
      }),
    ]),
    "cockpit",
    "the cockpit with the fix revising",
    (p) => has(p, "revising…") && has(p, '"Also log a warning'),
  );
  await shot(rig, "16-revising", "fix revising, with the spoken instruction");
  await show(
    rig,
    board([incident({ ...stages.ready, fix: { status: "tested", proposal: FIX_TWEAKED } })]),
    "cockpit",
    "the tweaked fix",
    (p) => has(p, "Tests 19/19"),
  );
  sparklineVisible(await shot(rig, "16-cockpit-tweaked", "cockpit after the tweak"));
  const slipMark = await rig.mark();
  await hold(rig, 200);
  await rig.waitForPage(
    "the slip hint",
    slipMark,
    (p) => p.screen === "cockpit" && hint(p).startsWith("Too short"),
  );

  // 17. The PR screen: from the confirm, page forward and back, return, merge.
  await show(
    rig,
    board([incident({ ...stages.ready, fix: { status: "tested", proposal: FIX_WITH_DETAIL } })]),
    "cockpit",
    "a PR with its diff",
  );
  await input(rig, "up", "cockpit", "cursor on ACCEPT", cursorOn("ACCEPT"));
  await input(rig, "click", "accept_confirm", "the confirm offering the PR", (p) =>
    hint(p).includes("2×TAP PR"),
  );
  const firstPage = await input(rig, "double_click", "pr_detail", "the PR screen, first page");
  const diffOf = (p: PageLine) => p.texts.slice(3, 7).join("|");
  await shot(rig, "17-pr-detail", `PR screen: ${firstPage.texts[0]}`);
  const secondPage = await input(
    rig,
    "down",
    "pr_detail",
    "one page on",
    (p) => diffOf(p) !== diffOf(firstPage),
  );
  await shot(rig, "17-pr-detail-scrolled", `PR screen: ${secondPage.texts[0]}`);
  await input(
    rig,
    "up",
    "pr_detail",
    "the first page again",
    (p) => diffOf(p) === diffOf(firstPage),
  );
  await input(rig, "click", "accept_confirm", "the confirm after the PR");
  await acceptHold(rig, "fix", FIX.pullRequest.headSha);

  // 18. Merging, and a restart of the hub under the cockpit.
  await show(rig, board([incident(stages.merging)]), "merging", "merging");
  await shot(rig, "18-merging", "merging PR #41");
  await show(rig, board([ready]), "cockpit", "the cockpit before the restart");
  const stopMark = await rig.mark();
  await rig.hub.stop();
  await rig.waitForPage(
    "the cockpit offline",
    stopMark,
    (p) => p.screen === "cockpit" && hint(p).endsWith(CONNECTION_MARK.offline),
  );
  rig.hub.setSnapshot(board([incident(stages.ready, { errorRateSeries: SERIES_AFTER_RESTART })]));
  const startMark = await rig.mark();
  await rig.hub.start();
  await rig.waitForPage(
    "the cockpit back online with the new series",
    startMark,
    (p) => p.screen === "cockpit" && has(p, "peak 57/min ▲") && online(p),
  );
  sparklineVisible(await shot(rig, "18-cockpit-reconnected", "cockpit after the hub restart"));
});
