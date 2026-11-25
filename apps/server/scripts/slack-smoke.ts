// Posts one labelled test thread through SlackChannel and prints a permalink per message.
// `--cleanup` deletes the messages the last run posted and posts nothing.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Incident } from "@oncall-hud/protocol";
import { readyText, resolvedText, triageText } from "../src/chat-text";
import { loadHandles, loadSlackConfig } from "../src/config";
import { FAKE_DIAGNOSIS } from "../src/fakes";
import type { Alert } from "../src/ports";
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

const alert: Alert = {
  issueId: "smoke-test",
  service: "checkout-api",
  title: "[OnCall HUD Slack smoke test, safe to ignore]",
  culprit: "scripts/slack-smoke.ts",
  issueUrl: "https://acme.sentry.io/issues/6012345678/",
  level: "error",
};
const incident: Incident = {
  incidentId: "SMOKE-TEST",
  service: alert.service,
  severity: "P1",
  sentryIssueUrl: alert.issueUrl,
  errorRateSeries: [],
  openedAt: Date.now(),
  phase: "triaging",
  steps: [],
};
const handles = loadHandles(process.env);

const posted: PostedMessage[] = [];
const slack = new SlackChannel({ config, onPosted: (message) => posted.push(message) });
try {
  const { threadRef } = await slack.post({
    channel: "incidents",
    text: triageText(incident, alert),
  });
  await slack.post({
    channel: "incidents",
    text: readyText(incident, FAKE_DIAGNOSIS, handles),
    threadRef,
  });
  // Sent together, as the incident service does, so a shared channel shows one broadcast reply.
  const resolved = resolvedText(FAKE_DIAGNOSIS, handles);
  await Promise.all([
    slack.post({ channel: "incidents", text: resolved, threadRef }),
    slack.post({ channel: "status", text: resolved }),
  ]);
} finally {
  writeFileSync(STATE_PATH, JSON.stringify(posted));
}

for (const message of posted) {
  const where = message.threadTs ? `reply in ${message.threadTs}` : "top level";
  const broadcast = message.broadcast ? ", also sent to the channel" : "";
  console.log(
    `${message.ts} (${where}${broadcast}): ${await client.getPermalink(message.channel, message.ts)}`,
  );
}
console.log(`Remove them with: pnpm --filter @oncall-hud/server slack:smoke --cleanup`);
