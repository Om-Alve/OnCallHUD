// Posts one labelled test thread through SlackChannel and prints a permalink per message.
// `--cleanup` deletes the messages the last run posted and posts nothing.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlertFacts } from "@oncall-hud/protocol/v2";
import { readyText, resolvedText, triageText } from "../src/chat-text";
import { loadHandles, loadSlackConfig } from "../src/config";
import { sampleQueued, sampleReady, sampleResolved } from "../src/samples";
import { type PostedMessage, SlackChannel, SlackClient } from "../src/slack";

const STATE_PATH = join(tmpdir(), "oncall-hud-slack-smoke.json");

const config = loadSlackConfig(process.env);
if (!config) {
  console.error(
    "SLACK_BOT_TOKEN, SLACK_INCIDENTS_CHANNEL and SLACK_STATUS_CHANNEL are required. Set them in oncall-hud/.env.",
  );
  process.exit(1);
}
const client = new SlackClient({ token: config.botToken });

if (process.argv.includes("--cleanup")) {
  if (!existsSync(STATE_PATH)) {
    console.log("Nothing to clean up");
    process.exit(0);
  }
  const posted: PostedMessage[] = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  // Replies go first so the root leaves no "This message was deleted" placeholder.
  for (const message of posted.reverse()) {
    await client.deleteMessage(message.channel, message.ts);
    console.log(`Deleted ${message.ts}`);
  }
  rmSync(STATE_PATH);
  process.exit(0);
}

const alert: AlertFacts = {
  issueId: "smoke-test",
  service: "checkout-api",
  title: "[OnCall HUD Slack smoke test, safe to ignore]",
  culprit: "scripts/slack-smoke.ts",
  issueUrl: "https://acme.sentry.io/issues/6012345678/",
  level: "error",
};
const now = Date.now();
const incident = { ...sampleQueued(alert, now), incidentId: "SMOKE-TEST" };
const ready = { ...sampleReady(alert, now), incidentId: "SMOKE-TEST" };
const resolvedIncident = {
  ...sampleResolved(alert, { openedAt: now, mergedAt: now, resolvedAt: now }),
  incidentId: "SMOKE-TEST",
};
const handles = loadHandles(process.env);

const posted: PostedMessage[] = [];
const slack = new SlackChannel({ config, onPosted: (message) => posted.push(message) });
try {
  const { threadRef } = await slack.post({
    audience: "incidents",
    text: triageText(incident, alert, false),
  });
  await slack.post({
    audience: "incidents",
    text: readyText(ready, handles),
    threadRef,
  });
  // A shared channel gets one threaded reply; separate channels get a reply and a status post.
  const resolved = resolvedText(resolvedIncident, 5 * 60_000, handles);
  await slack.post({ audience: "incidents+status", text: resolved, threadRef });
} finally {
  writeFileSync(STATE_PATH, JSON.stringify(posted));
}

for (const message of posted) {
  const where = message.threadTs ? `reply in ${message.threadTs}` : "top level";
  console.log(
    `${message.ts} (${where}): ${await client.getPermalink(message.channel, message.ts)}`,
  );
}
console.log(`Remove them with: pnpm --filter @oncall-hud/server slack:smoke --cleanup`);
