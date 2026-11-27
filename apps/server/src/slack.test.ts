import { describe, expect, it } from "vitest";
import type { HttpFetch } from "./ports";
import { SlackChannel, type SlackConfig } from "./slack";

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
  const fetch: HttpFetch = async (url, init) => {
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

    expect(await slack.post({ audience: "incidents", text: "root" })).toEqual({
      threadRef: "100.1",
    });
    expect(await slack.post({ audience: "incidents", text: "reply", threadRef: "100.1" })).toEqual({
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

  it("rejects with Slack's error code when the answer is ok:false", async () => {
    const { fetch } = scriptedFetch([Response.json({ ok: false, error: "channel_not_found" })]);
    const slack = new SlackChannel({ config: SPLIT, fetch });
    await expect(slack.post({ audience: "incidents", text: "a" })).rejects.toThrow(
      "Slack chat.postMessage failed: channel_not_found",
    );
  });

  it("sends a thread-and-status message as one plain reply when both share a channel", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.5")]);
    const slack = new SlackChannel({ config: SAME, fetch });
    expect(
      await slack.post({ audience: "incidents+status", text: "resolved", threadRef: "100.1" }),
    ).toEqual({ threadRef: "100.1" });
    expect(calls.map((call) => call.params)).toEqual([
      {
        channel: "C1",
        text: "resolved",
        unfurl_links: "false",
        unfurl_media: "false",
        thread_ts: "100.1",
      },
    ]);
  });

  it("posts a threaded reply and a status line when the channels differ", async () => {
    const { fetch, calls } = scriptedFetch([posted("C1", "100.5"), posted("C2", "200.1")]);
    const slack = new SlackChannel({ config: SPLIT, fetch });
    expect(
      await slack.post({ audience: "incidents+status", text: "resolved", threadRef: "100.1" }),
    ).toEqual({ threadRef: "100.1" });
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
    expect(await slack.post({ audience: "incidents", text: "a" })).toEqual({ threadRef: "100.1" });
    expect(slept).toEqual([3000]);
    expect(calls).toHaveLength(2);
  });

  it("gives up after a second 429", async () => {
    const limited = () => new Response("", { status: 429, headers: { "Retry-After": "1" } });
    const { fetch, calls } = scriptedFetch([limited(), limited()]);
    const slack = new SlackChannel({ config: SPLIT, fetch, sleep: async () => {} });
    await expect(slack.post({ audience: "incidents", text: "a" })).rejects.toThrow(
      "Slack chat.postMessage failed: ratelimited",
    );
    expect(calls).toHaveLength(2);
  });
});
