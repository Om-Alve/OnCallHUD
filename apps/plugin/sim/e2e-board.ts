import { CONNECTION_MARK } from "../src/screens/chrome";
import { type BaseRig, type PageLine, runServerScenario } from "./rig";

// Two incidents on the real server with fake adapters: the inbox, an accept on one, the other
// re-testing because of it, an alert that joins the first, and errors after its merge.

const SERVER_PORT = 8798;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const has = (page: PageLine, fragment: string) => page.texts.some((t) => t.includes(fragment));
const title = (page: PageLine) => page.texts[0] ?? "";
const hint = (page: PageLine) => page.texts.at(-1) ?? "";
/** The inbox's rows, top to bottom: two lines each, the first with the id and the status. */
const rows = (page: PageLine) => page.texts.slice(3, -1);
/** The row of `id` names it with its service and status, and says on its second line what broke. */
const row = (page: PageLine, id: string, service: string, status: string, what: string) =>
  rows(page).some((r) => {
    const [first = "", second = ""] = r.split("\n");
    return first.includes(`${id} · ${service}`) && first.includes(status) && second.includes(what);
  });

// One agent, so the second incident queues behind the first; a long re-test, so the lens can open
// the other card while it runs; and a watch long enough to outlast the rest of the run: the
// regression is caused, not waited for.
const env = {
  SENTRY_WEBHOOK_SECRET: "sim-e2e-board",
  MAX_AGENTS: "1",
  FAKE_AGENT_STEP_MS: "2000",
  FAKE_RETEST_MS: "12000",
  WATCH_MS: "120000",
  WATCH_GRACE_MS: "2000",
};

interface BoardIncident {
  incidentId: string;
  issues: unknown[];
  stage: {
    phase: string;
    fix?: { status: string };
    revert?: { status: string };
    rollback?: { status: string };
  };
}

async function board(rig: BaseRig): Promise<BoardIncident[]> {
  const response = await fetch(`${rig.serverUrl}/api/incidents/active`, {
    headers: rig.apiHeaders,
  });
  return ((await response.json()) as { incidents: BoardIncident[] }).incidents;
}

async function trigger(
  rig: BaseRig,
  crash: string,
): Promise<{ incidentId: string; outcome: string }> {
  const response = await fetch(`${rig.serverUrl}/api/demo/trigger-crash`, {
    method: "POST",
    headers: { ...rig.apiHeaders, "content-type": "application/json" },
    body: JSON.stringify({ crash }),
  });
  if (response.status !== 202)
    throw new Error(`trigger-crash ${crash} answered ${response.status}`);
  return (await response.json()) as { incidentId: string; outcome: string };
}

const bothTested = (incident: BoardIncident | undefined) =>
  incident?.stage.phase === "ready" &&
  incident.stage.fix?.status === "tested" &&
  incident.stage.revert?.status === "tested";

/** Holds the ring for `ms`, measured from the press. */
async function hold(rig: BaseRig, ms: number): Promise<void> {
  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(ms - (Date.now() - pressedAt));
  await rig.input("long_press_release");
}

await runServerScenario("sim:e2e board", { port: SERVER_PORT, env }, async (rig) => {
  const start = await rig.mark();
  await rig.waitForPage(
    "standby online against the real server",
    start,
    (p) => p.screen === "standby" && hint(p).endsWith(CONNECTION_MARK.online),
  );

  // Two different crashes: two incidents. The first one's card comes up on its own; the second
  // only shows as a count on it.
  const crashMark = await rig.mark();
  const first = await trigger(rig, "checkout");
  await rig.waitForPage("the first incident's card", crashMark, (p) => p.screen === "diagnosing");
  const second = await trigger(rig, "inventory");
  if (first.outcome !== "opened" || second.outcome !== "opened") {
    throw new Error(`expected two new incidents, got ${JSON.stringify([first, second])}`);
  }
  const a = first.incidentId;
  const b = second.incidentId;
  rig.pass(`checkout opened ${a}, inventory opened ${b}`);
  const counting = await rig.waitForPage(
    `${a}'s card counting ${b} as new`,
    crashMark,
    (p) => p.screen === "diagnosing" && title(p).endsWith("+1 NEW · inventory-api"),
  );
  rig.pass(
    `the lens stayed on ${a}, its title naming the new one: ${JSON.stringify(title(counting))}`,
  );

  // With one agent the second waits for it: the inbox says so, and so does its card.
  const queuedMark = await rig.mark();
  await rig.input("double_click");
  const waiting = await rig.waitForPage(
    "the inbox with one diagnosing and one waiting",
    queuedMark,
    (p) =>
      p.screen === "inbox" &&
      row(p, a, "checkout-api", "Diagnosing ▶", "(reading 'price')") &&
      row(p, b, "inventory-api", "Waiting for agent", "RangeError: Invalid array length"),
  );
  rig.pass(`before the diagnosis each row names its alert: ${JSON.stringify(rows(waiting))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-0-inbox-alerts")}`);
  await rig.input("down");
  await rig.input("click");
  const queued = await rig.waitForPage(
    `${b}'s queued card`,
    queuedMark,
    (p) =>
      p.screen === "queued" &&
      title(p).includes("SENTRY ALERT") &&
      has(p, `1 of 1 agents busy: ${a} checkout-api`) &&
      has(p, "RangeError: Invalid array length · POST /inventory/reserve"),
  );
  rig.pass(`${b} waits for the agent ${a} holds: ${JSON.stringify(queued.texts.slice(3, 5))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-0-queued")}`);
  const backToA = await rig.mark();
  await rig.input("double_click");
  await rig.waitForPage("the inbox again", backToA, (p) => p.screen === "inbox");
  await rig.input("up");
  await rig.input("click");
  await rig.waitForPage(`${a}'s card again`, backToA, (p) => title(p).includes(a));

  await rig.waitFor("both incidents with a tested fix and revert", async () => {
    const incidents = await board(rig);
    return incidents.length === 2 && incidents.every(bothTested);
  });
  const cockpit = await rig.waitForPage(
    `${a}'s cockpit`,
    crashMark,
    (p) => p.screen === "cockpit" && title(p).includes(a) && has(p, "Fix #") && has(p, "REVERT"),
  );
  rig.pass(`${a}'s cockpit offers the fix and the revert: ${JSON.stringify(cockpit.texts[5])}`);

  // A third alert in the same function of the same release joins the first incident: a count on
  // its title, no new incident, and the lens does not move.
  const joinMark = await rig.mark();
  const joined = await trigger(rig, "checkout-preview");
  if (joined.outcome !== "joined" || joined.incidentId !== a) {
    throw new Error(`expected checkout-preview to join ${a}, got ${JSON.stringify(joined)}`);
  }
  const counted = await rig.waitForPage(
    `${a}'s title with two errors`,
    joinMark,
    (p) => p.screen === "cockpit" && title(p).includes(`${a} · 2 errors`),
  );
  if ((await board(rig)).length !== 2) throw new Error("the joined alert opened an incident");
  // B has been on the inbox screen, so the count is no longer NEW; it must not have grown.
  if (!title(counted).endsWith(" +1")) {
    throw new Error(`the count of other incidents changed: ${JSON.stringify(title(counted))}`);
  }
  rig.pass(`checkout-preview joined ${a}: the title reads ${JSON.stringify(title(counted))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-1-cockpit-joined")}`);

  // The inbox: both incidents decide-ready, the older first; the joined one shows ×2, and each
  // row says what broke.
  const inboxMark = await rig.mark();
  await rig.input("double_click");
  const inbox = await rig.waitForPage("the inbox", inboxMark, (p) => p.screen === "inbox");
  if (title(inbox) !== "INBOX · 2 OPEN · 2 NEED YOU") {
    throw new Error(`inbox title ${JSON.stringify(title(inbox))}`);
  }
  const [rowA = "", rowB = ""] = rows(inbox);
  if (
    rows(inbox).length !== 2 ||
    !rowA.startsWith(`▶ P1  ${a} · checkout-api ×2`) ||
    !row(inbox, a, "checkout-api ×2", "Fix + revert √", "Null cart.items in v2.14.3") ||
    !rowB.startsWith(`     P1  ${b} · inventory-api`) ||
    !row(inbox, b, "inventory-api", "Fix + revert √", "Negative qty reaches reserveStock")
  ) {
    throw new Error(`inbox rows ${JSON.stringify(inbox.texts)}`);
  }
  rig.pass(`the inbox lists ${a} above ${b}, each with its cause: ${JSON.stringify(rows(inbox))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-2-inbox")}`);

  // Open the first and show the revert beside the fix.
  const openMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage(
    `${a}'s cockpit from the inbox`,
    openMark,
    (p) => p.screen === "cockpit" && title(p).includes(a) && has(p, "▶ FIX"),
  );
  rig.pass(`saved ${await rig.screenshot("board-3-two-proposals-fix")}`);
  const revertMark = await rig.mark();
  await rig.input("down");
  await rig.waitForPage(
    "the revert on the panel",
    revertMark,
    (p) => p.screen === "cockpit" && has(p, "▶ REVERT") && has(p, "Revert #"),
  );
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-3-two-proposals-revert")}`);
  await rig.input("up");

  // Accept the first one's fix.
  const confirmMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm", confirmMark, (p) => p.screen === "accept_confirm");
  const holdMark = await rig.mark();
  await hold(rig, 2300);
  await rig.waitForPage("the undo bar", holdMark, (p) => p.screen === "undo");
  await rig.waitForPage(`${a} watching`, holdMark, (p) => p.screen === "watching");
  rig.pass(`${a} merged and the lens watches it`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-4-watching")}`);

  // The merge moved main, so the other incident's proposals re-test, and its accept waits.
  const b1 = (await board(rig)).find((i) => i.incidentId === b);
  if (b1?.stage.fix?.status !== "retesting") {
    throw new Error(`${b} did not re-test after ${a} merged: ${JSON.stringify(b1?.stage)}`);
  }
  const retestInboxMark = await rig.mark();
  await rig.input("double_click");
  const retestInbox = await rig.waitForPage(
    "the inbox with the re-test",
    retestInboxMark,
    (p) =>
      p.screen === "inbox" &&
      (rows(p)[0] ?? "").includes(b) &&
      row(p, b, "inventory-api", "Re-testing", "Negative qty reaches reserveStock") &&
      (rows(p)[1] ?? "").includes(a) &&
      row(p, a, "checkout-api ×2", "Watching", "Guard empty cart → return 400"),
  );
  rig.pass(
    `the inbox puts ${b} re-testing above ${a} watching: ${JSON.stringify(rows(retestInbox))}`,
  );
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-5-inbox-retesting")}`);

  const reason = `Re-testing: ${a} merged first`;
  const openB = await rig.mark();
  await rig.input("up");
  await rig.input("click");
  await rig.waitForPage(
    `${b}'s cockpit saying why it waits`,
    openB,
    (p) => p.screen === "cockpit" && title(p).includes(b) && hint(p).startsWith(`▲ ${reason}`),
  );
  const refuseMark = await rig.mark();
  await rig.input("click");
  const refused = await rig.waitForPage(
    "the refused accept",
    refuseMark,
    (p) => p.screen === "cockpit" && hint(p).startsWith(`× ${reason}`),
  );
  if ((await rig.effects(refuseMark)).some((e) => JSON.stringify(e.effect).includes("ACCEPT"))) {
    throw new Error("the lens sent an ACCEPT for a proposal that is re-testing");
  }
  rig.pass(`a tap on FIX is refused on the lens: ${JSON.stringify(hint(refused))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-6-refused-accept")}`);

  const retestedMark = await rig.mark();
  await rig.waitForPage(
    `${b}'s fix tested again`,
    retestedMark,
    (p) =>
      p.screen === "cockpit" &&
      title(p).includes(b) &&
      has(p, "Fix #") &&
      has(p, "24/24 √") &&
      !hint(p).includes("Re-testing"),
  );
  const acceptB = await rig.mark();
  await rig.input("click");
  await rig.waitForPage(`${b}'s accept confirm`, acceptB, (p) => p.screen === "accept_confirm");
  rig.pass(`after the re-test ${b}'s fix opens the accept confirm`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-7-acceptable-again")}`);
  await rig.input("click");

  // The same issue again after the grace period: errors continued, and the first one regresses.
  const regressMark = await rig.mark();
  const again = await trigger(rig, "checkout");
  if (again.outcome !== "seen" || again.incidentId !== a) {
    throw new Error(`expected the checkout crash to count on ${a}, got ${JSON.stringify(again)}`);
  }
  await rig.input("double_click");
  const regressedInbox = await rig.waitForPage(
    "the inbox with the regression on top",
    regressMark,
    (p) =>
      p.screen === "inbox" &&
      (rows(p)[0] ?? "").includes(a) &&
      (row(p, a, "checkout-api ×2", "Errors back ×", "Guard empty cart → return 400") ||
        row(p, a, "checkout-api ×2", "Rollback ready √", "Guard empty cart → return 400")),
  );
  rig.pass(`${a} regressed and leads the inbox: ${JSON.stringify(rows(regressedInbox))}`);
  const openRegressed = await rig.mark();
  await rig.input("up");
  await rig.input("click");
  const regressed = await rig.waitForPage(
    `${a}'s regressed card with the rollback tested`,
    openRegressed,
    (p) => p.screen === "regressed" && has(p, "Rollback #") && has(p, "17/17 √"),
  );
  rig.pass(`the regressed card offers the rollback: ${JSON.stringify(regressed.texts[5])}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("board-8-regressed")}`);
});
