// Two real incidents on the lens against a live stack that is already running with MAX_AGENTS=1
// (pnpm demo:up): the checkout crash and the quantity-update crash of the demo app, the second
// queued behind the first; the first one's fix accepted and merged; the second re-tested on the
// new main and then accepted; then the checkout crash again after the first one's grace period, so
// its errors continue, and its rollback accepted and merged. It never starts, stops or resets the
// stack.
//
// Usage: pnpm sim:live-board [--server http://localhost:8787] [--grace <seconds>]
//   --grace is the server's WATCH_GRACE_MS in seconds (default 60): the second checkout crash is
//   sent once it has passed since the first merge.
import type { Incident } from "@oncall-hud/protocol";
import {
  ACCEPT_HOLD_MS,
  activeBoard,
  type BaseRig,
  fail,
  has,
  hint,
  hold,
  type PageLine,
  rows,
  runLiveScenario,
  runStamp,
  sleep,
  title,
} from "./rig";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const SERVER = option("--server") ?? "http://localhost:8787";
const GRACE_S = Number(option("--grace") ?? "60");
const RUN = runStamp();

const rowOf = (page: PageLine, id: string) => rows(page).findIndex((r) => r.includes(`${id} ·`));

async function incident(rig: BaseRig, id: string): Promise<Incident | undefined> {
  return (await activeBoard(rig)).incidents.find((i) => i.incidentId === id);
}

async function trigger(rig: BaseRig, crash: "checkout" | "cart-quantity"): Promise<number> {
  const response = await fetch(`${SERVER}/api/demo/trigger-crash`, {
    method: "POST",
    headers: { ...rig.apiHeaders, "content-type": "application/json" },
    body: JSON.stringify({ crash }),
  });
  const answer = (await response.json()) as { mode?: string; crashes?: number };
  if (response.status !== 202 || answer.mode !== "live") {
    fail(`trigger-crash ${crash} answered ${response.status} ${JSON.stringify(answer)}`);
  }
  return answer.crashes ?? 0;
}

/** Ready with a tested fix and no slot still being prepared or re-tested. */
function settledReady(found: Incident | undefined): boolean {
  const stage = found?.stage;
  if (stage?.phase !== "ready" || stage.fix?.status !== "tested") return false;
  return stage.revert === undefined || ["tested", "failed"].includes(stage.revert.status);
}

function describeSlots(found: Incident | undefined): string {
  const stage = found?.stage;
  if (stage?.phase !== "ready") return stage?.phase ?? "gone";
  const fix = stage.fix;
  const revert = stage.revert;
  return [
    fix
      ? `fix ${fix.status}${"proposal" in fix && fix.proposal ? ` #${fix.proposal.pullRequest.number}` : ""}`
      : "no fix",
    revert
      ? `revert of ${revert.commit.sha.slice(0, 7)} ${revert.status}${revert.status === "failed" ? ` (${revert.reason})` : ""}`
      : "no revert",
  ].join(", ");
}

await runLiveScenario("sim:live-board", SERVER, async (rig) => {
  let t0 = 0;
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  const step = (what: string) => rig.pass(`[${t0 === 0 ? "before" : at()}] ${what}`);
  const shot = async (name: string) => {
    await sleep(400);
    step(`saved ${await rig.screenshot(`live-board-${RUN}-${name}`)}`);
  };

  /** Goes to the inbox unless the lens is on it, moves the cursor to `id`'s row and opens it. */
  async function openFromInbox(id: string, match: (p: PageLine) => boolean): Promise<PageLine> {
    const last = (await rig.pages()).at(-1);
    let inbox: PageLine;
    if (last?.screen === "inbox") inbox = last;
    else {
      const inboxMark = await rig.mark();
      await rig.input("double_click");
      inbox = await rig.waitForPage("the inbox", inboxMark, (p) => p.screen === "inbox", {
        timeoutMs: 20_000,
        intervalMs: 500,
      });
    }
    const cursor = rows(inbox).findIndex((r) => r.startsWith("▶"));
    const target = rowOf(inbox, id);
    if (target < 0) fail(`${id} is not on the inbox: ${JSON.stringify(rows(inbox))}`);
    for (let i = cursor; i < target; i++) await rig.input("down");
    for (let i = cursor; i > target; i--) await rig.input("up");
    await sleep(300);
    const openMark = await rig.mark();
    await rig.input("click");
    // A queued or diagnosing card names its incident in the body, the others in the title.
    return rig.waitForPage(
      `${id}'s card`,
      openMark,
      (p) => p.texts.some((t) => t.includes(id)) && match(p),
      { timeoutMs: 20_000, intervalMs: 500 },
    );
  }

  /** On a cockpit or regressed card with the cursor on the first item: confirm, hold, undo, merge. */
  async function accept(id: string, kind: string, settles: (p: PageLine) => boolean) {
    const confirmMark = await rig.mark();
    await rig.input("click");
    const confirm = await rig.waitForPage(
      `${id}'s accept confirm`,
      confirmMark,
      (p) => p.screen === "accept_confirm",
      { timeoutMs: 20_000, intervalMs: 500 },
    );
    if (!title(confirm).startsWith(`CONFIRM ${kind}`)) {
      fail(`the confirm is not for the ${kind.toLowerCase()}: ${JSON.stringify(title(confirm))}`);
    }
    const holdMark = await rig.mark();
    const { releasedAt } = await hold(rig, ACCEPT_HOLD_MS);
    await rig.waitForPage("the undo bar", holdMark, (p) => p.screen === "undo", {
      timeoutMs: 20_000,
      intervalMs: 500,
    });
    const settled = await rig.waitForPage(`${id} after the merge`, holdMark, settles, {
      timeoutMs: 90_000,
      intervalMs: 500,
    });
    return { releasedAt, settledAt: Date.now(), settled };
  }

  // 0. An empty board with one agent.
  const before = await activeBoard(rig);
  if (before.incidents.length > 0) {
    fail("the server has open incidents; run pnpm demo:reset and restart the stack");
  }
  if (before.agents.max !== 1) {
    fail(`the server runs ${before.agents.max} agents; start the stack with MAX_AGENTS=1`);
  }

  // 1. Two different crashes: two incidents, the second waiting for the agent.
  t0 = Date.now();
  // Back to back, so the second alert arrives while the first one's agent runs.
  step(`1 the checkout crash: ${await trigger(rig, "checkout")} requests answered 500`);
  step(`1 the quantity crash: ${await trigger(rig, "cart-quantity")} requests answered 500`);
  let queuedId: string | undefined;
  const both = await rig.waitFor(
    "two incidents, one diagnosing and one waiting for the agent",
    async () => {
      const { incidents } = await activeBoard(rig);
      const waiting = incidents.find((i) => i.stage.phase === "queued");
      if (waiting) queuedId ??= waiting.incidentId;
      return incidents.length === 2 ? incidents : undefined;
    },
    { timeoutMs: 60_000, intervalMs: 300 },
  );
  // The agent may finish the first before the second's alert; then the limit was never reached.
  if (queuedId === undefined) {
    await sleep(3000);
    queuedId = (await activeBoard(rig)).incidents.find(
      (i) => i.stage.phase === "queued",
    )?.incidentId;
  }
  if (queuedId === undefined)
    fail("neither incident waited for the agent; the limit was not reached");
  const b = queuedId;
  const a = both.find((i) => i.incidentId !== b)?.incidentId ?? fail("no first incident");
  for (const found of both) {
    step(
      `1 ${found.incidentId} opened ${((found.openedAt - t0) / 1000).toFixed(1)} s after the first trigger: ${found.issues[0]?.title}`,
    );
  }
  step(`1 ${a} took the one agent and ${b} waited`);
  const queued = await openFromInbox(b, (p) => p.screen === "queued").catch(() => undefined);
  if (queued) {
    if (!has(queued, `1 of 1 agents busy: ${a} checkout-api`)) {
      fail(`${b}'s queued card does not name the busy agent: ${JSON.stringify(queued.texts)}`);
    }
    step(`1 ${b}'s card says why it waits: ${JSON.stringify(queued.texts.slice(3, 5))}`);
    await shot("1-queued");
  } else {
    step(`1 ${b} left the queue before the lens could open its card`);
  }

  // 2. Both diagnosed, one after the other.
  await rig.waitFor(
    "both incidents ready with a tested fix",
    async () => {
      const { incidents } = await activeBoard(rig);
      return incidents.length === 2 && incidents.every(settledReady);
    },
    { timeoutMs: 300_000, intervalMs: 1000 },
  );
  for (const id of [a, b]) step(`2 ${id}: ${describeSlots(await incident(rig, id))}`);
  if ((await rig.pages()).at(-1)?.screen !== "inbox") await rig.input("double_click");
  const inbox = await rig.waitFor(
    "the inbox with both ready",
    async () => {
      const last = (await rig.pages()).at(-1);
      return last?.screen === "inbox" && title(last) === "INBOX · 2 OPEN · 2 NEED YOU"
        ? last
        : undefined;
    },
    { timeoutMs: 20_000, intervalMs: 500 },
  );
  step(`2 the inbox: ${JSON.stringify(rows(inbox))}`);
  await shot("2-inbox");

  // 3. Accept the first one's fix.
  const aCockpit = await openFromInbox(a, (p) => p.screen === "cockpit" && has(p, "▶ FIX"));
  step(`3 ${a}'s cockpit: ${JSON.stringify(aCockpit.texts[5])}`);
  await shot("3-a-cockpit");
  const aAccepted = await accept(
    a,
    "MERGE",
    (p) => p.screen === "watching" && title(p).includes(a),
  );
  const aWatching = (await incident(rig, a))?.stage;
  if (aWatching?.phase !== "watching") fail(`${a} is ${aWatching?.phase} after the merge`);
  const mergeSha = aWatching.merged.mergeSha;
  step(
    `3 ${a} merged fix PR #${aWatching.merged.proposal.pullRequest.number} as ${mergeSha.slice(0, 7)}, ${((aWatching.merged.mergedAt - aAccepted.releasedAt) / 1000).toFixed(1)} s after the release; the lens watched at ${((aAccepted.settledAt - aAccepted.releasedAt) / 1000).toFixed(1)} s`,
  );
  await shot("3-a-watching");

  // 4. The merge moved main: the other one re-tests, and its accept is refused until it has.
  const bStage = (await incident(rig, b))?.stage;
  if (bStage?.phase !== "ready" || bStage.fix?.status !== "retesting") {
    fail(`${b} did not re-test after ${a} merged: ${describeSlots(await incident(rig, b))}`);
  }
  if (bStage.fix.mergedBy !== a) fail(`${b}'s re-test names ${bStage.fix.mergedBy}, not ${a}`);
  const headBefore = bStage.fix.proposal.pullRequest.headSha;
  const reason = `Re-testing: ${a} merged first`;
  const bCockpit = await openFromInbox(b, (p) => p.screen === "cockpit");
  const refuseMark = await rig.mark();
  if (!hint(bCockpit).includes(reason)) {
    fail(`${b}'s cockpit does not say why: ${JSON.stringify(hint(bCockpit))}`);
  }
  await rig.input("click");
  const refused = await rig
    .waitForPage("the refused accept", refuseMark, (p) => hint(p).startsWith(`× ${reason}`), {
      timeoutMs: 10_000,
      intervalMs: 500,
    })
    .catch(async () => {
      // The re-test may have finished before the tap.
      if ((await incident(rig, b))?.stage.phase === "ready") return undefined;
      throw new Error("no refusal");
    });
  if (refused) {
    if ((await rig.effects(refuseMark)).some((e) => JSON.stringify(e.effect).includes("ACCEPT"))) {
      fail("the lens sent an ACCEPT for a proposal that is re-testing");
    }
    step(`4 a tap on FIX is refused on the lens: ${JSON.stringify(hint(refused))}`);
    await shot("4-b-refused");
  } else {
    step(`4 ${b}'s re-test finished before the tap; no refusal to show`);
  }
  const retested = await rig.waitFor(
    `${b}'s fix tested on ${mergeSha.slice(0, 7)}`,
    async () => {
      const found = await incident(rig, b);
      const stage = found?.stage;
      if (stage?.phase === "ready" && stage.fix?.status === "failed") {
        fail(`${b}'s re-test failed: ${stage.fix.reason}`);
      }
      return settledReady(found) && stage?.phase === "ready" && stage.fix?.status === "tested"
        ? stage.fix.proposal
        : undefined;
    },
    { timeoutMs: 180_000, intervalMs: 1000 },
  );
  if (retested.testedOn !== mergeSha) {
    fail(`${b}'s fix was tested on ${retested.testedOn.slice(0, 7)}, not ${mergeSha.slice(0, 7)}`);
  }
  if (retested.pullRequest.headSha === headBefore) fail(`${b}'s re-test pushed nothing`);
  step(
    `4 ${b}'s fix re-tested on ${mergeSha.slice(0, 7)}: head ${headBefore.slice(0, 7)} → ${retested.pullRequest.headSha.slice(0, 7)}, ${JSON.stringify(retested.tests)} · ${describeSlots(await incident(rig, b))}`,
  );

  // 5. Accept the second one's fix.
  const bReady = await openFromInbox(
    b,
    (p) => p.screen === "cockpit" && has(p, "▶ FIX") && !hint(p).includes("Re-testing"),
  );
  await shot("5-b-cockpit-retested");
  step(`5 ${b}'s cockpit: ${JSON.stringify(bReady.texts[5])}`);
  const bAccepted = await accept(
    b,
    "MERGE",
    (p) => p.screen === "watching" && title(p).includes(b),
  );
  const bWatching = (await incident(rig, b))?.stage;
  if (bWatching?.phase !== "watching") fail(`${b} is ${bWatching?.phase} after the merge`);
  step(
    `5 ${b} merged fix PR #${bWatching.merged.proposal.pullRequest.number} as ${bWatching.merged.mergeSha.slice(0, 7)}, ${((bWatching.merged.mergedAt - bAccepted.releasedAt) / 1000).toFixed(1)} s after the release`,
  );
  await shot("5-b-watching");

  // 6. The checkout crash again once the first merge's grace period is over: its errors continue.
  const graceEnds = aWatching.merged.mergedAt + GRACE_S * 1000 + 5000;
  if (Date.now() < graceEnds) {
    step(`6 waiting ${((graceEnds - Date.now()) / 1000).toFixed(0)} s for ${a}'s grace period`);
    await sleep(graceEnds - Date.now());
  }
  const againAt = Date.now();
  const crashA = /quantity/.test(both.find((i) => i.incidentId === a)?.issues[0]?.title ?? "")
    ? "cart-quantity"
    : "checkout";
  step(`6 the ${crashA} crash again: ${await trigger(rig, crashA)} requests answered 500`);
  const regressedAt = await rig.waitFor(
    `${a} regressed`,
    async () => ((await incident(rig, a))?.stage.phase === "regressed" ? Date.now() : undefined),
    { timeoutMs: 300_000, intervalMs: 1000 },
  );
  step(`6 ${a} regressed ${((regressedAt - againAt) / 1000).toFixed(1)} s after the crash`);
  const rollback = await rig.waitFor(
    `${a}'s rollback tested`,
    async () => {
      const stage = (await incident(rig, a))?.stage;
      if (stage?.phase !== "regressed") return undefined;
      if (stage.rollback.status === "failed") fail(`the rollback failed: ${stage.rollback.reason}`);
      return stage.rollback.status === "tested"
        ? { proposal: stage.rollback.proposal, events: stage.eventsSinceMerge }
        : undefined;
    },
    { timeoutMs: 180_000, intervalMs: 1000 },
  );
  step(
    `6 ${a}'s rollback is tested ${((Date.now() - againAt) / 1000).toFixed(1)} s after the crash: PR #${rollback.proposal.pullRequest.number}, ${JSON.stringify(rollback.proposal.tests)}, ${rollback.events} events since the merge`,
  );
  const regressedCard = await openFromInbox(
    a,
    (p) => p.screen === "regressed" && has(p, `Rollback #${rollback.proposal.pullRequest.number}`),
  );
  step(`6 ${a}'s regressed card: ${JSON.stringify(regressedCard.texts.slice(3, 7))}`);
  await shot("6-a-regressed");
  const rolledBack = await accept(a, "ROLLBACK", (p) => p.screen === "rolled_back");
  const closed = (await activeBoard(rig)).recent.find((r) => r.incidentId === a)?.stage;
  if (closed?.phase !== "escalated" || closed.reason !== "rolled_back") {
    fail(`${a} closed as ${JSON.stringify(closed)}, not rolled back`);
  }
  step(
    `6 ${a}'s rollback merged and it escalated, ${((rolledBack.settledAt - rolledBack.releasedAt) / 1000).toFixed(1)} s after the release: ${JSON.stringify(rolledBack.settled.texts.slice(3, 6))}`,
  );
  await shot("6-a-rolled-back");

  // 7. The second one's watch passes.
  await rig.input("click");
  const resolved = await rig.waitFor(
    `${b} resolved`,
    async () => {
      const found = (await activeBoard(rig)).recent.find((r) => r.incidentId === b)?.stage;
      if (found && found.phase !== "resolved") fail(`${b} closed as ${found.phase}`);
      return found;
    },
    { timeoutMs: 600_000, intervalMs: 2000 },
  );
  step(`7 ${b} resolved after its watch (${resolved.phase})`);
  console.log(
    `sim:live-board ok: ${a} merged, regressed and rolled back; ${b} re-tested on ${mergeSha.slice(0, 7)}, merged and resolved`,
  );
});
