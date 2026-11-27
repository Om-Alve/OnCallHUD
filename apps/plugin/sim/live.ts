// The lens-driven live run: the real plugin in the simulator against a live stack that is already
// running (pnpm demo:up). It triggers the crash, waits for Sentry's alert and the agent's PR on
// the lens, sends a spoken tweak, opens the PR screen and accepts or rejects. It never starts,
// stops or resets the stack.
//
// Usage: pnpm sim:live [--server http://localhost:8787] [--reject] [--skip-voice]
//                      [--accept-revert]                (accept the revert, not the fix)
//                      [--restart]   (after the cockpit, wait for someone to restart the server,
//                                     then check the lens and the board are as before)
//                      [--cockpit-deadline <seconds>]   (crash to cockpit, default 60, PLAN.md)
import { readFileSync } from "node:fs";
import {
  type BoardMessage,
  bearer,
  hudSocketProtocols,
  type Incident,
  parseServerMessage,
  tokenFromAuthorization,
  VOICE_SAMPLE_RATE,
} from "@oncall-hud/protocol";
import { WebSocket } from "ws";
import { ENV_FILE, readEnvValue } from "../../server/scripts/env-file";
import { SPOKEN_INSTRUCTION, spokenPcm } from "../../server/scripts/spoken-pcm";
import { CONNECTION_MARK } from "../src/screens/chrome";
import { SPARK } from "../src/screens/cockpit";
import { menuFor } from "../src/view";
import { decodePng, litPixels } from "./png";
import { type BaseRig, type PageLine, runLiveScenario } from "./rig";

const args = process.argv.slice(2);
const serverAt = args.indexOf("--server");
const SERVER = (serverAt >= 0 ? args[serverAt + 1] : undefined) ?? "http://localhost:8787";
const REJECT = args.includes("--reject");
const SKIP_VOICE = REJECT || args.includes("--skip-voice");
const ACCEPT_REVERT = args.includes("--accept-revert");
const RESTART = args.includes("--restart");
const deadlineAt = args.indexOf("--cockpit-deadline");
const COCKPIT_DEADLINE_S = deadlineAt >= 0 ? Number(args[deadlineAt + 1]) : 60;
if (!Number.isFinite(COCKPIT_DEADLINE_S) || COCKPIT_DEADLINE_S <= 0) {
  console.error("--cockpit-deadline takes a number of seconds, e.g. --cockpit-deadline 60");
  process.exit(1);
}
// Only OWNER_SECRET is read from .env, so no other credential enters this process or Vite. The rig
// pairs the glasses and itself with it.
const OWNER_SECRET = process.env.OWNER_SECRET || readEnvValue(ENV_FILE, "OWNER_SECRET");
if (!OWNER_SECRET) {
  console.error("sim:live needs OWNER_SECRET, from the environment or oncall-hud/.env");
  process.exit(1);
}
/** The rig's own device token, set once the rig has paired itself. */
let rigToken = "";
const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
// Local time, so the screenshots sort by run and match the console's clock.
const RUN = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

const TWEAK_MS = 240_000;
// The merge, then the server's watch of the error rate (5 minutes unless WATCH_MS says otherwise).
const TO_RESOLVED_MS = 8 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const has = (page: PageLine, fragment: string) => page.texts.some((t) => t.includes(fragment));
const hint = (page: PageLine) => page.texts.at(-1) ?? "";
const flat = (page: PageLine) => page.texts.join("\n").replace(/\n/g, " ");
/** The fix's badge: "PR #41" when it is the only proposal, "Fix #41" beside a revert. */
const PR_BADGE = /(?:PR|Fix) #(\d+)/;

function fail(message: string): never {
  throw new Error(message);
}

async function active(): Promise<BoardMessage> {
  const parsed = parseServerMessage(
    await (await fetch(`${SERVER}/api/incidents/active`, { headers: bearer(rigToken) })).json(),
  );
  if (!parsed.ok) fail(`the server's board does not parse: ${parsed.error}`);
  if (parsed.message.type !== "BOARD") fail(`the server answered ${parsed.message.type}`);
  return parsed.message;
}

/** The fix on the only open incident, when it is tested. */
function testedFix(incident: Incident | undefined) {
  const stage = incident?.stage;
  return stage?.phase === "ready" && stage.fix?.status === "tested" ? stage.fix.proposal : null;
}

/** Waits for a page like rig.waitForPage, with a timeout of its own. */
async function page(
  rig: BaseRig,
  what: string,
  since: number,
  timeoutMs: number,
  match: (p: PageLine) => boolean,
): Promise<PageLine> {
  return rig.waitFor(what, async () => (await rig.pages(since)).filter(match).at(-1), {
    timeoutMs,
    intervalMs: 500,
  });
}

await runLiveScenario(`sim:live${REJECT ? " --reject" : ""}`, SERVER, OWNER_SECRET, async (rig) => {
  rigToken = tokenFromAuthorization(rig.apiHeaders.Authorization) ?? "";
  let triggeredAt = 0;
  const since = () =>
    triggeredAt === 0
      ? "before the trigger"
      : `${((Date.now() - triggeredAt) / 1000).toFixed(1)} s`;
  const step = (what: string) => rig.pass(`[${since()}] ${what}`);
  const shot = async (name: string) => {
    await sleep(400);
    const file = await rig.screenshot(`live-${RUN}-${name}`);
    step(`saved ${file}`);
    return file;
  };

  // 1. Standby with the live server's status.
  const before = await active();
  if (before.incidents.length > 0) {
    const open = before.incidents.map((i) => `${i.incidentId} ${i.stage.phase}`).join(", ");
    fail(`the server has open incidents (${open}); run pnpm demo:reset and restart the stack`);
  }
  const firstService = before.services[0] ?? "";
  await rig.waitForPage(
    "standby online with the live server's services",
    -1,
    (p) =>
      p.screen === "standby" &&
      has(p, "● ALL SYSTEMS NOMINAL") &&
      has(p, firstService) &&
      hint(p).endsWith(CONNECTION_MARK.online),
  );
  step(`1 standby shows the live server's status (services: ${before.services.join(", ")})`);
  await shot("1-standby");

  // 2. The crash, Sentry's alert, the agent's PR on the cockpit.
  const crashMark = await rig.mark();
  triggeredAt = Date.now();
  const response = await fetch(`${SERVER}/api/demo/trigger-crash`, {
    method: "POST",
    headers: bearer(rigToken),
  });
  const trigger = (await response.json()) as { mode?: string; crashes?: number; error?: string };
  if (response.status !== 202 || trigger.mode !== "live") {
    fail(
      `trigger-crash answered ${response.status} ${JSON.stringify(trigger)}; the server needs DEMO_APP_URL`,
    );
  }
  step(`2 POST /api/demo/trigger-crash sent ${trigger.crashes} crashing checkouts`);
  // One deadline from the trigger to the cockpit, the definition of done's 60 s by default.
  const deadline = triggeredAt + COCKPIT_DEADLINE_S * 1000;
  const late = (what: string): never =>
    fail(
      `${what} within ${COCKPIT_DEADLINE_S} s of the crash: ${since()} had passed (--cockpit-deadline ${COCKPIT_DEADLINE_S})`,
    );
  await page(
    rig,
    "the diagnosing screen",
    crashMark,
    Math.max(0, deadline - Date.now()),
    (p) => p.screen === "diagnosing",
  ).catch(() => late("the lens did not reach diagnosing"));
  step("2 the lens shows diagnosing (Sentry's alert reached the server)");
  await shot("2-diagnosing");
  const cockpit = await page(
    rig,
    "the cockpit with a real PR and the error rate",
    crashMark,
    Math.max(0, deadline - Date.now()),
    (p) => p.screen === "cockpit" && PR_BADGE.test(flat(p)) && has(p, "/min"),
  ).catch(() => late("the cockpit with a PR and the error rate did not show"));
  if (Date.now() > deadline) late("the cockpit showed, but not");
  const cockpitAt = since();
  const prNumber = Number(PR_BADGE.exec(flat(cockpit))?.[1]);
  if (prNumber === 412)
    fail("the cockpit shows PR #412, the fake adapter's PR; the stack is not live");
  const cockpitFile = await shot("2-cockpit");
  // Above the 269 pixels of a bare baseline, and below half the box: a broken image or a flat
  // full-scale series lights most of it.
  const lit = litPixels(decodePng(readFileSync(cockpitFile)), SPARK);
  const box = SPARK.width * SPARK.height;
  if (lit < 500) fail(`no sparkline on the cockpit (${lit} lit pixels in its box)`);
  if (lit > box / 2) fail(`the sparkline box is mostly lit (${lit} of ${box} pixels)`);
  const opened = await active();
  const incident = opened.incidents[0];
  const fix = testedFix(incident);
  if (incident === undefined || fix === null || incident.stage.phase !== "ready") {
    fail(
      `the server has no tested fix after the cockpit appeared: ${JSON.stringify(opened).slice(0, 200)}`,
    );
  }
  const prUrl = fix.pullRequest.url;
  step(
    `2 cockpit at ${cockpitAt} (deadline ${COCKPIT_DEADLINE_S} s): ${incident.incidentId} · PR #${prNumber} · sparkline ${lit} of ${box} pixels lit · ${prUrl}`,
  );
  step(
    `2 the server opened ${incident.incidentId} ${((incident.openedAt - triggeredAt) / 1000).toFixed(1)} s after the trigger`,
  );
  const fixBefore = fix.summary;

  if (RESTART) {
    // The proposals as GitHub holds them once nothing is being prepared, then a restart.
    const settled = await rig.waitFor(
      "the incident with no proposal still being prepared",
      async () => {
        const stage = (await active()).incidents[0]?.stage;
        return stage?.phase === "ready" && stage.revert?.status !== "preparing" ? stage : undefined;
      },
      { timeoutMs: 180_000, intervalMs: 1000 },
    );
    const proposals = (stage: typeof settled) =>
      [stage.fix, stage.revert]
        .map((slot) =>
          slot && "proposal" in slot && slot.proposal
            ? `${slot.status} #${slot.proposal.pullRequest.number}@${slot.proposal.pullRequest.headSha.slice(0, 7)}`
            : (slot?.status ?? "-"),
        )
        .join(", ");
    const before = proposals(settled);
    step(`R ${incident.incidentId} before the restart: ${before}. Restart the server now.`);
    await rig.waitFor(
      "the server to stop",
      async () =>
        !(await fetch(`${SERVER}/healthz`).then(
          (r) => r.ok,
          () => false,
        )),
      { timeoutMs: 600_000, intervalMs: 250 },
    );
    const downAt = Date.now();
    const downMark = await rig.mark();
    step("R the server stopped");
    // Reported, not required: on a short outage the simulator has drawn no offline mark.
    const offline = await page(
      rig,
      "the lens offline",
      downMark,
      15_000,
      (p) => p.screen === "cockpit" && !hint(p).endsWith(CONNECTION_MARK.online),
    ).catch(() => undefined);
    step(
      offline
        ? `R the lens marks the connection lost: ${JSON.stringify(hint(offline).slice(-12))}`
        : "R no offline page reached the rig's console within 15 s; the screenshot shows the lens",
    );
    await shot("R-offline");
    await rig.waitFor(
      "the server to answer again",
      async () =>
        fetch(`${SERVER}/healthz`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeoutMs: 600_000, intervalMs: 250 },
    );
    step(`R the server answers again after ${((Date.now() - downAt) / 1000).toFixed(1)} s`);
    const back = await page(
      rig,
      "the same cockpit online again",
      downMark,
      60_000,
      (p) =>
        p.screen === "cockpit" &&
        hint(p).endsWith(CONNECTION_MARK.online) &&
        p.texts[0]?.includes(incident.incidentId) === true &&
        PR_BADGE.exec(flat(p))?.[1] === String(prNumber),
    );
    step(
      `R the lens shows ${incident.incidentId}'s cockpit again: ${JSON.stringify(back.texts[5])}`,
    );
    await shot("R-cockpit-after-restart");
    const after = (await active()).incidents;
    const restored = after[0]?.stage;
    if (
      after.length !== 1 ||
      after[0]?.incidentId !== incident.incidentId ||
      restored?.phase !== "ready"
    ) {
      fail(
        `after the restart the board holds ${after.map((i) => `${i.incidentId} ${i.stage.phase}`).join(", ")}`,
      );
    }
    if (proposals(restored) !== before)
      fail(`the proposals changed: ${before} → ${proposals(restored)}`);
    step(
      `R the board after the restart: ${proposals(restored)}${restored.notice ? ` · notice "${restored.notice}"` : ""}`,
    );
  }

  if (REJECT) {
    // Cursor to REJECT, open the confirm, confirm.
    const downs = menuFor(incident as Parameters<typeof menuFor>[0]).indexOf("reject");
    for (let i = 0; i < downs; i++) {
      await rig.input("down");
      await sleep(300);
    }
    const rejectMark = await rig.mark();
    await rig.input("click");
    await rig.waitForPage("the reject confirm", rejectMark, (p) => p.screen === "reject_confirm");
    await shot("3-reject-confirm");
    const confirmMark = await rig.mark();
    await rig.input("click");
    const rejects = async () =>
      (await rig.effects(confirmMark)).filter((e) => JSON.stringify(e.effect).includes('"REJECT"'));
    await rig.waitFor("a REJECT from the plugin", async () => (await rejects()).length > 0);
    await sleep(500);
    if ((await rejects()).length !== 1) fail(`the plugin sent ${(await rejects()).length} REJECT`);
    step("3 the reject confirm sent REJECT");
    await page(rig, "the escalated screen", confirmMark, 60_000, (p) => p.screen === "escalated");
    step("3 the lens shows escalated");
    await shot("4-escalated");
    console.log(
      `sim:live --reject ok: ${incident.incidentId} · PR #${prNumber} closed ${prUrl} · cockpit at ${cockpitAt}, escalated at ${since()} after the trigger`,
    );
    return;
  }

  // 3. A spoken tweak, sent as the plugin would send it: the simulator's microphone is silent here.
  if (!SKIP_VOICE) {
    const pcm = spokenPcm();
    const socketUrl = new URL("/ws/hud", SERVER);
    socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(socketUrl, hudSocketProtocols(rigToken));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const voiceMark = await rig.mark();
    const voiceSentAt = Date.now();
    socket.send(
      JSON.stringify({
        type: "VOICE_TWEAK",
        incidentId: incident.incidentId,
        sampleRate: VOICE_SAMPLE_RATE,
        pcmBase64: Buffer.from(pcm).toString("base64"),
      }),
    );
    step(`3 sent ${(pcm.length / 32000).toFixed(2)} s of speech: "${SPOKEN_INSTRUCTION}"`);
    try {
      const revising = await page(
        rig,
        "the cockpit revising the fix, with the transcript",
        voiceMark,
        30_000,
        (p) => p.screen === "cockpit" && has(p, "revising…") && /warning/i.test(flat(p)),
      );
      step(`3 the lens shows the fix revising: ${JSON.stringify(revising.texts[5])}`);
      await shot("3-revising");
      await page(
        rig,
        "the cockpit after the tweak",
        revising.id,
        TWEAK_MS,
        (p) => p.screen === "cockpit" && !has(p, "revising…"),
      );
      const revised = (await active()).incidents[0];
      const stage = revised?.stage;
      if (stage?.phase === "ready" && stage.notice !== undefined) {
        fail(`the tweak failed: ${stage.notice}`);
      }
      const fixed = testedFix(revised);
      if (fixed === null) fail(`after the tweak the fix is not tested: ${JSON.stringify(stage)}`);
      const fixAfter = fixed.summary;
      if (fixAfter === fixBefore) fail(`the fix line did not change: "${fixAfter}"`);
      if ((fixed.appliedTweaks ?? []).length === 0) fail("the server recorded no applied tweak");
      step(
        `3 the cockpit shows the changed fix line ${((Date.now() - voiceSentAt) / 1000).toFixed(1)} s after the speech was sent: "${fixBefore}" → "${fixAfter}"`,
      );
      await shot("3-cockpit-tweaked");
    } finally {
      socket.close();
    }
  }

  // 4. The confirm, the PR screen, one page down, back. With --accept-revert the cursor first
  // moves to REVERT once the revert is tested.
  let accepted = { kind: "fix", number: prNumber, url: prUrl };
  if (ACCEPT_REVERT) {
    const withRevert = await rig.waitFor(
      "a tested revert beside the fix",
      async () => {
        const open = (await active()).incidents[0];
        const stage = open?.stage;
        if (stage?.phase === "ready" && stage.revert?.status === "failed") {
          fail(`the revert failed: ${stage.revert.reason}`);
        }
        return stage?.phase === "ready" && stage.revert?.status === "tested" ? stage : undefined;
      },
      { timeoutMs: 180_000, intervalMs: 1000 },
    );
    const revert = withRevert.revert?.status === "tested" ? withRevert.revert : fail("no revert");
    accepted = {
      kind: "revert",
      number: revert.proposal.pullRequest.number,
      url: revert.proposal.pullRequest.url,
    };
    step(
      `4 the revert of ${revert.commit.sha.slice(0, 7)} "${revert.commit.subject}" is tested: PR #${accepted.number}, ${JSON.stringify(revert.proposal.tests)}`,
    );
    const cursorMark = await rig.mark();
    await rig.input("down");
    await page(
      rig,
      "the cockpit with the cursor on REVERT",
      cursorMark,
      10_000,
      (p) => p.screen === "cockpit" && has(p, "▶ REVERT") && has(p, `Revert #${accepted.number}`),
    );
    await shot("4-cockpit-revert");
  }
  const confirmMark = await rig.mark();
  await rig.input("click");
  const confirm = await rig.waitForPage(
    "the accept confirm offering the PR",
    confirmMark,
    (p) => p.screen === "accept_confirm" && hint(p).includes("2×TAP PR"),
  );
  if (
    ACCEPT_REVERT &&
    !(confirm.texts[0] ?? "").startsWith(`CONFIRM REVERT · PR #${accepted.number}`)
  ) {
    fail(`the confirm does not offer the revert: ${JSON.stringify(confirm.texts[0])}`);
  }
  await shot("4-accept-confirm");
  const prMark = await rig.mark();
  await rig.input("double_click");
  const prPage = await rig.waitForPage("the PR screen", prMark, (p) => p.screen === "pr_detail");
  step(`4 the PR screen: ${prPage.texts[0]}`);
  await shot("4-pr-detail");
  const scrollMark = await rig.mark();
  await rig.input("down");
  const scrolled = await page(
    rig,
    "the PR screen one page on",
    scrollMark,
    10_000,
    (p) => p.screen === "pr_detail" && p.texts[0] !== prPage.texts[0],
  );
  step(`4 scrolled once: ${scrolled.texts[0]}`);
  await shot("4-pr-detail-scrolled");
  const backMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm again", backMark, (p) => p.screen === "accept_confirm");
  step("4 back on the accept confirm");

  // 5. Hold, undo bar, the watch, resolved, standby.
  const holdMark = await rig.mark();
  const pressedAt = Date.now();
  await rig.input("long_press");
  await sleep(2300 - (Date.now() - pressedAt));
  await rig.input("long_press_release");
  const releasedAt = Date.now();
  await rig.waitForPage("the undo bar", holdMark, (p) => p.screen === "undo");
  const accepts = (await rig.effects(holdMark)).filter((e) =>
    JSON.stringify(e.effect).includes('"ACCEPT"'),
  );
  if (accepts.length !== 1) fail(`the 2.3 s hold sent ${accepts.length} ACCEPT`);
  step("5 a 2.3 s hold sent one ACCEPT and the undo bar shows");
  await shot("5-undo");
  await page(rig, "the watch", holdMark, 60_000, (p) => p.screen === "watching");
  const watchingAt = Date.now();
  const watched = (await active()).incidents[0]?.stage;
  if (watched?.phase !== "watching") fail(`after the merge the incident is ${watched?.phase}`);
  if (watched.merged.kind !== accepted.kind) {
    fail(`the server merged the ${watched.merged.kind}, not the ${accepted.kind}`);
  }
  step(
    `5 merged ${accepted.kind} PR #${accepted.number} ${((watched.merged.mergedAt - releasedAt) / 1000).toFixed(1)} s after the release (the server's mergedAt); the lens showed the watch at ${((watchingAt - releasedAt) / 1000).toFixed(1)} s; approved by ${watched.merged.acceptedBy?.name ?? "nobody"}`,
  );
  await shot("5-watching");
  const resolved = await page(
    rig,
    "the resolved screen",
    holdMark,
    TO_RESOLVED_MS,
    (p) => p.screen === "resolved",
  );
  step(`5 the lens shows resolved: ${JSON.stringify(resolved.texts[3])}`);
  await shot("5-resolved");
  const resolvedAt = since();
  const tapMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage(
    "standby after the tap",
    tapMark,
    (p) =>
      p.screen === "standby" && has(p, `${incident.incidentId} · ${incident.service} · resolved`),
  );
  step("5 a tap returned to standby");
  await shot("6-standby");
  console.log(
    `sim:live ok: ${incident.incidentId} · ${accepted.kind} PR #${accepted.number} merged ${accepted.url} · cockpit at ${cockpitAt}, resolved at ${resolvedAt} after the trigger`,
  );
});
