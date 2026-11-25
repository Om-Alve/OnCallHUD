import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { type Fetch, SlackChannel, type SlackConfig } from "./slack";

const SAME: SlackConfig = { botToken: "xoxb-test", incidentsChannel: "C1", statusChannel: "C1" };
const SPLIT: SlackConfig = { botToken: "xoxb-test", incidentsChannel: "C1", statusChannel: "C2" };

interface Call {
  url: string;
  authorization: string;
  params: Record<string, string>;
}

/** Answers each request with the next scripted response and records what was sent. */
function scriptedFetch(responses: Response[]) {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({
      url,
      authorization: new Headers(init.headers).get("authorization") ?? "",
      params: Object.fromEntries(new URLSearchParams(String(init.body))),
    });
    const next = responses.shift();
    if (!next) throw new Error(`unscripted request to ${url}`);
    return next;
  };
  return { fetch, calls };
}

const posted = (channel: string, ts: string) => Response.json({ ok: true, channel, ts });

describe("SlackChannel", () => {
  it("returns the root ts as the thread for a root post and for a reply", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.1"), posted("C1", "100.2")]);
    const slack = new SlackChannel({ config: SPLIT, fetch });

    expect(await slack.post({ channel: "incidents", text: "root" })).toEqual({
      threadRef: "100.1",
    });
    expect(await slack.post({ channel: "incidents", text: "reply", threadRef: "100.1" })).toEqual({
      threadRef: "100.1",
    });
    expect(calls).toEqual([
      {
        url: "https://slack.com/api/chat.postMessage",
        authorization: "Bearer xoxb-test",
        params: { channel: "C1", text: "root", unfurl_links: "false", unfurl_media: "false" },
      },
      {
        url: "https://slack.com/api/chat.postMessage",
        authorization: "Bearer xoxb-test",
        params: {
          channel: "C1",
          text: "reply",
          unfurl_links: "false",
          unfurl_media: "false",
          thread_ts: "100.1",
        },
      },
    ]);
  });

  it("sends incidents and status posts to their configured channels", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "1.1"), posted("C2", "2.1")]);
    const slack = new SlackChannel({ config: SPLIT, fetch });
    await slack.post({ channel: "incidents", text: "a" });
    await slack.post({ channel: "status", text: "b" });
    expect(calls.map((call) => call.params.channel)).toEqual(["C1", "C2"]);
  });

  it("rejects with Slack's error code when the answer is ok:false", async () => {
    const { fetch } = scriptedFetch([Response.json({ ok: false, error: "channel_not_found" })]);
    const slack = new SlackChannel({ config: SPLIT, fetch });
    await expect(slack.post({ channel: "incidents", text: "a" })).rejects.toThrow(
      "Slack chat.postMessage failed: channel_not_found",
    );
  });

  it("broadcasts the threaded reply and drops the status post when both share a channel", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.1"), posted("C1", "100.5")]);
    const slack = new SlackChannel({ config: SAME, fetch });
    await slack.post({ channel: "incidents", text: "triage" });

    const results = await Promise.all([
      slack.post({ channel: "incidents", text: "resolved", threadRef: "100.1" }),
      slack.post({ channel: "status", text: "resolved" }),
    ]);

    expect(results).toEqual([{ threadRef: "100.1" }, { threadRef: "100.1" }]);
    expect(calls.map((call) => call.params)).toEqual([
      { channel: "C1", text: "triage", unfurl_links: "false", unfurl_media: "false" },
      {
        channel: "C1",
        text: "resolved",
        unfurl_links: "false",
        unfurl_media: "false",
        thread_ts: "100.1",
        reply_broadcast: "true",
      },
    ]);
  });

  it("keeps a threaded reply out of the channel when no status post follows", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.2")]);
    const slack = new SlackChannel({ config: SAME, fetch });
    await slack.post({ channel: "incidents", text: "ready", threadRef: "100.1" });
    expect(calls.map((call) => call.params.reply_broadcast)).toEqual([undefined]);
  });

  it("posts the threaded reply and the status line separately when the channels differ", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.5"), posted("C2", "200.1")]);
    const slack = new SlackChannel({ config: SPLIT, fetch });
    await Promise.all([
      slack.post({ channel: "incidents", text: "resolved", threadRef: "100.1" }),
      slack.post({ channel: "status", text: "resolved" }),
    ]);
    expect(calls.map((call) => call.params)).toEqual([
      {
        channel: "C1",
        text: "resolved",
        unfurl_links: "false",
        unfurl_media: "false",
        thread_ts: "100.1",
      },
      { channel: "C2", text: "resolved", unfurl_links: "false", unfurl_media: "false" },
    ]);
  });

  it("waits out one 429 for its Retry-After and then posts", async () => {
    const limited = () => new Response("", { status: 429, headers: { "Retry-After": "3" } });
    const { fetch, calls } = scriptedFetch([limited(), posted("C1", "100.1")]);
    const slept: number[] = [];
    const slack = new SlackChannel({
      config: SPLIT,
      fetch,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(await slack.post({ channel: "incidents", text: "a" })).toEqual({ threadRef: "100.1" });
    expect(slept).toEqual([3000]);
    expect(calls).toHaveLength(2);
  });

  it("gives up after a second 429", async () => {
    const limited = () => new Response("", { status: 429, headers: { "Retry-After": "1" } });
    const { fetch, calls } = scriptedFetch([limited(), limited()]);
    const slack = new SlackChannel({ config: SPLIT, fetch, sleep: async () => {} });
    await expect(slack.post({ channel: "incidents", text: "a" })).rejects.toThrow(
      "Slack chat.postMessage failed: ratelimited",
    );
    expect(calls).toHaveLength(2);
  });
});

describe("the slack config group", () => {
  it("picks the slack chat adapter when the group is complete", () => {
    const logged: string[] = [];
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      SLACK_BOT_TOKEN: "xoxb-test",
      SLACK_INCIDENTS_CHANNEL: "C1",
      SLACK_STATUS_CHANNEL: "C1",
    });
    const ports = buildPorts(config, (message) => logged.push(message));
    expect(ports.chat).toHaveLength(1);
    expect(ports.chat[0]).toBeInstanceOf(SlackChannel);
    expect(logged).toEqual([
      "adapters: fixer=fake sourceControl=fake chat=slack incidentLog=fake runbooks=fake metrics=fake transcriber=fake",
    ]);
  });

  it("is absent when every variable is blank", () => {
    expect(
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", SLACK_BOT_TOKEN: "", SLACK_STATUS_CHANNEL: " " })
        .slack,
    ).toBeUndefined();
  });

  it.each([
    [
      { SLACK_BOT_TOKEN: "xoxb-test" },
      "SLACK_INCIDENTS_CHANNEL and SLACK_STATUS_CHANNEL are required when SLACK_BOT_TOKEN is set.",
    ],
    [
      { SLACK_BOT_TOKEN: "xoxb-test", SLACK_INCIDENTS_CHANNEL: "C1" },
      "SLACK_STATUS_CHANNEL is required when SLACK_BOT_TOKEN and SLACK_INCIDENTS_CHANNEL are set.",
    ],
    [
      { SLACK_INCIDENTS_CHANNEL: "C1", SLACK_STATUS_CHANNEL: "C1" },
      "SLACK_BOT_TOKEN is required when SLACK_INCIDENTS_CHANNEL and SLACK_STATUS_CHANNEL are set.",
    ],
  ])("names the missing variable for %j", (env, message) => {
    expect(() => loadConfig({ SENTRY_WEBHOOK_SECRET: "x", ...env })).toThrow(message);
  });
});
