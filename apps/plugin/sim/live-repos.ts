// Two real incidents on two repositories, on the lens against a live stack that is already
// running (pnpm demo:up) with GITHUB_REPO naming a repository for inventory-api beside
// checkout-api's: the checkout crash and the inventory crash, each diagnosed in its own
// repository; inventory's fix accepted and merged, which leaves checkout's fix as tested, since
// its main did not move; then checkout's fix accepted and merged, and both watches pass. It never
// starts, stops or resets the stack.
//
// Usage: pnpm sim:live-repos [--server http://localhost:8787]
import type { Incident } from "@oncall-hud/protocol";
import {
  acceptOnLens,
  activeBoard,
  describeSlots,
  fail,
  has,
  openFromInbox,
  rows,
  runLiveScenario,
  runStamp,
  settledReady,
  sleep,
  title,
  triggerLiveCrash,
} from "./rig";

const args = process.argv.slice(2);
const SERVER = args.includes("--server")
  ? (args[args.indexOf("--server") + 1] ?? "")
  : "http://localhost:8787";
const RUN = runStamp();

await runLiveScenario("sim:live-repos", SERVER, async (rig) => {
  let t0 = 0;
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  const step = (what: string) => rig.pass(`[${t0 === 0 ? "before" : at()}] ${what}`);
  const shot = async (name: string) => {
    await sleep(400);
    step(`saved ${await rig.screenshot(`live-repos-${RUN}-${name}`)}`);
  };
  const incident = async (id: string): Promise<Incident> =>
    (await activeBoard(rig)).incidents.find((i) => i.incidentId === id) ??
    fail(`${id} is not open`);
  const fixOf = (found: Incident) => {
    const stage = found.stage;
    if (stage.phase !== "ready" || stage.fix?.status !== "tested") {
      fail(`${found.incidentId} has no tested fix: ${describeSlots(found)}`);
    }
    return stage.fix.proposal;
  };

  // 0. An empty board.
  if ((await activeBoard(rig)).incidents.length > 0) {
    fail("the server has open incidents; run pnpm demo:reset and restart the stack");
  }

  // 1. A crash in each service: two incidents, each on its service's repository.
  t0 = Date.now();
  step(`1 the checkout crash: ${await triggerLiveCrash(rig, "checkout")} requests answered 500`);
  step(`1 the inventory crash: ${await triggerLiveCrash(rig, "inventory")} requests answered 500`);
  const both = await rig.waitFor(
    "an incident on each service",
    async () => {
      const { incidents } = await activeBoard(rig);
      const services = new Set(incidents.map((i) => i.service));
      return services.has("checkout-api") && services.has("inventory-api") ? incidents : undefined;
    },
    { timeoutMs: 90_000, intervalMs: 300 },
  );
  if (both.length !== 2) fail(`expected two incidents, got ${both.length}`);
  const checkout = both.find((i) => i.service === "checkout-api") ?? fail("no checkout incident");
  const inventory =
    both.find((i) => i.service === "inventory-api") ?? fail("no inventory incident");
  const a = checkout.incidentId;
  const b = inventory.incidentId;
  for (const found of both) {
    step(
      `1 ${found.incidentId} on ${found.service} goes to ${found.repository}, opened ${((found.openedAt - t0) / 1000).toFixed(1)} s after the first trigger: ${found.issues[0]?.title}`,
    );
  }
  if (checkout.repository === inventory.repository) {
    fail(
      `both incidents are on ${checkout.repository}; GITHUB_REPO names no repository for inventory-api`,
    );
  }

  // 2. Both diagnosed, each by an agent in its own repository.
  await rig.waitFor(
    "both incidents ready with a tested fix",
    async () => {
      const { incidents } = await activeBoard(rig);
      return incidents.length === 2 && incidents.every(settledReady);
    },
    { timeoutMs: 300_000, intervalMs: 1000 },
  );
  const fixes = new Map<string, ReturnType<typeof fixOf>>();
  for (const id of [a, b]) {
    const found = await incident(id);
    const fix = fixOf(found);
    fixes.set(id, fix);
    if (!fix.pullRequest.url.includes(`/${found.repository}/`)) {
      fail(`${id}'s PR ${fix.pullRequest.url} is not on ${found.repository}`);
    }
    step(
      `2 ${id}: ${describeSlots(found)} · ${fix.pullRequest.url} · tested on ${fix.testedOn.slice(0, 7)} · ${fix.summary}`,
    );
  }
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

  // 3. Accept inventory's fix: it merges on inventory's repository.
  await openFromInbox(rig, b, (p) => p.screen === "cockpit" && has(p, "▶ FIX"));
  await shot("3-inventory-cockpit");
  const bAccepted = await acceptOnLens(
    rig,
    b,
    "MERGE",
    (p) => p.screen === "watching" && title(p).includes(b),
  );
  const bStage = (await incident(b)).stage;
  if (bStage.phase !== "watching") fail(`${b} is ${bStage.phase} after the merge`);
  step(
    `3 ${b} merged fix PR #${bStage.merged.proposal.pullRequest.number} on ${inventory.repository} as ${bStage.merged.mergeSha.slice(0, 7)}, ${((bStage.merged.mergedAt - bAccepted.releasedAt) / 1000).toFixed(1)} s after the release`,
  );
  await shot("3-inventory-watching");

  // 4. Checkout's main did not move, so its fix is still the tested one: no re-test.
  await sleep(5000);
  const aAfter = await incident(a);
  const aFix = fixOf(aAfter);
  const aBefore = fixes.get(a) ?? fail("no checkout fix");
  if (
    aFix.pullRequest.headSha !== aBefore.pullRequest.headSha ||
    aFix.testedOn !== aBefore.testedOn
  ) {
    fail(`${a}'s fix changed after ${b} merged on another repository`);
  }
  if (aAfter.main?.sha === bStage.merged.mergeSha) {
    fail(`${a} took ${inventory.repository}'s merge for its own main`);
  }
  step(
    `4 ${a} is untouched by the merge on ${inventory.repository}: ${describeSlots(aAfter)}, still tested on ${aFix.testedOn.slice(0, 7)}`,
  );

  // 5. Accept checkout's fix: it merges on checkout's repository.
  await openFromInbox(rig, a, (p) => p.screen === "cockpit" && has(p, "▶ FIX"));
  await shot("5-checkout-cockpit");
  const aAccepted = await acceptOnLens(
    rig,
    a,
    "MERGE",
    (p) => p.screen === "watching" && title(p).includes(a),
  );
  const aStage = (await incident(a)).stage;
  if (aStage.phase !== "watching") fail(`${a} is ${aStage.phase} after the merge`);
  step(
    `5 ${a} merged fix PR #${aStage.merged.proposal.pullRequest.number} on ${checkout.repository} as ${aStage.merged.mergeSha.slice(0, 7)}, ${((aStage.merged.mergedAt - aAccepted.releasedAt) / 1000).toFixed(1)} s after the release`,
  );
  await shot("5-checkout-watching");

  // 6. Both watches pass.
  for (const id of [b, a]) {
    const closed = await rig.waitFor(
      `${id} resolved`,
      async () => {
        const found = (await activeBoard(rig)).recent.find((r) => r.incidentId === id)?.stage;
        if (found && found.phase !== "resolved") fail(`${id} closed as ${found.phase}`);
        return found;
      },
      { timeoutMs: 600_000, intervalMs: 2000 },
    );
    step(`6 ${id} ${closed.phase} after its watch`);
  }
  console.log(
    `sim:live-repos ok: ${a} merged on ${checkout.repository} and ${b} on ${inventory.repository}, neither re-tested for the other`,
  );
});
