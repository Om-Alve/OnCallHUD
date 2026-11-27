import { ACCEPT_HOLD_MS, has, hold, online, runServerScenario, sleep, triggerCrash } from "./rig";

const SERVER_PORT = 8796;

// Only what the server needs: every credential is absent, so every adapter is its fake. A short
// watch, so the merged fix resolves within the run.
const env = {
  SENTRY_WEBHOOK_SECRET: "sim-e2e",
  FAKE_AGENT_STEP_MS: "1200",
  WATCH_MS: "6000",
  WATCH_GRACE_MS: "2000",
};

await runServerScenario("sim:e2e", { port: SERVER_PORT, env }, async (rig) => {
  const start = await rig.mark();
  await rig.waitForPage(
    "standby online against the real server",
    start,
    (p) => p.screen === "standby" && has(p, "ALL SYSTEMS NOMINAL") && online(p),
  );
  rig.pass("standby shows the real server's status");
  rig.pass(`saved ${await rig.screenshot("e2e-1-standby")}`);

  const crashMark = await rig.mark();
  const { incidentId } = await triggerCrash(rig);
  rig.pass(`POST /api/demo/trigger-crash opened ${incidentId}`);

  await rig.waitForPage("the diagnosing screen", crashMark, (p) => p.screen === "diagnosing");
  rig.pass("the lens went to diagnosing");
  await sleep(1500);
  rig.pass(`saved ${await rig.screenshot("e2e-2-diagnosing")}`);

  // The fake agent blames a commit, so the cockpit offers the fix beside a revert and its badge
  // names the kind.
  const cockpit = await rig.waitForPage(
    "the cockpit with the fix and the revert",
    crashMark,
    (p) => p.screen === "cockpit" && has(p, "Fix #") && has(p, "REVERT") && has(p, "/min"),
  );
  rig.pass(`the lens went to the cockpit: ${JSON.stringify(cockpit.texts.slice(3, 6))}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("e2e-3-cockpit")}`);

  // Voice: hold on the cockpit, the server's fake transcriber hears its sentence, the lens shows
  // it for review, and a tap sends it. The fake fixer rewrites the fix line from it, with the
  // cockpit showing the fix revising meanwhile.
  const voiceMark = await rig.mark();
  const holdAt = Date.now();
  await rig.input("long_press");
  await rig.waitForPage("the recording screen", voiceMark, (p) => p.screen === "voice");
  await sleep(1500 - (Date.now() - holdAt));
  await rig.input("long_press_release");
  const review = await rig.waitForPage(
    "the review screen with the transcript",
    voiceMark,
    (p) => p.screen === "voice" && has(p, "Heard") && has(p, '"Also log a warning'),
  );
  rig.pass(`the lens asks to confirm the words: ${JSON.stringify(review.texts[4])}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("e2e-3a-voice-review")}`);
  await rig.input("click");
  const revising = await rig.waitForPage(
    "the cockpit with the fix revising",
    voiceMark,
    (p) => p.screen === "cockpit" && has(p, "revising…") && has(p, '"Also log a warning'),
  );
  rig.pass(`the tap on the review led to revising: ${JSON.stringify(revising.texts[5])}`);
  rig.pass(`saved ${await rig.screenshot("e2e-3b-revising")}`);
  const tweaked = await rig.waitForPage(
    "the cockpit with the tweaked fix line",
    voiceMark,
    (p) =>
      p.screen === "cockpit" &&
      !has(p, "revising…") &&
      p.texts.some((t) => t.replace(/\n/g, " ").includes("Log a warning before returning 400")),
  );
  rig.pass(`the cockpit shows the changed fix: ${JSON.stringify(tweaked.texts[5])}`);
  const voiceSends = (await rig.effects(voiceMark)).filter((e) => e.effect.type === "send_voice");
  if (voiceSends.length !== 1) throw new Error(`expected one send_voice, got ${voiceSends.length}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("e2e-3c-cockpit-tweaked")}`);

  const confirmMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm", confirmMark, (p) => p.screen === "accept_confirm");
  const holdMark = await rig.mark();
  await hold(rig, ACCEPT_HOLD_MS);
  const effects = (await rig.effects(holdMark)).filter(
    (e) => e.effect.type === "send" && JSON.stringify(e.effect.message).includes('"ACCEPT"'),
  );
  if (effects.length !== 1)
    throw new Error(`expected one ACCEPT, the plugin sent ${effects.length}`);
  rig.pass(`a ${ACCEPT_HOLD_MS / 1000} s hold sent one ACCEPT for the fix`);

  await rig.waitForPage(
    "the undo bar",
    holdMark,
    (p) => p.screen === "undo" && has(p, "Merging PR #"),
  );
  rig.pass("the server answered with the undo window and the lens shows the undo bar");
  rig.pass(`saved ${await rig.screenshot("e2e-4-undo")}`);

  await rig.waitForPage("the watch after the merge", holdMark, (p) => p.screen === "watching");
  rig.pass("the merge went through and the lens watches the error rate");
  rig.pass(`saved ${await rig.screenshot("e2e-4b-watching")}`);
  const resolved = await rig.waitForPage(
    "the resolved screen",
    holdMark,
    (p) => p.screen === "resolved",
  );
  rig.pass(`the watch passed and the lens shows ${JSON.stringify(resolved.texts[3])}`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("e2e-5-resolved")}`);

  const tapMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage(
    `standby listing ${incidentId}`,
    tapMark,
    (p) => p.screen === "standby" && has(p, `${incidentId} · checkout-api · resolved`),
  );
  rig.pass(`a tap returned to standby with ${incidentId} in the recent list`);
  await sleep(300);
  rig.pass(`saved ${await rig.screenshot("e2e-6-standby-after")}`);
});
