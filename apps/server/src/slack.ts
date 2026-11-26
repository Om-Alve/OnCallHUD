import { z } from "zod";
import type { ChatChannel, ChatPost } from "./ports";

const BASE_URL = "https://slack.com/api";

export interface SlackConfig {
  botToken: string;
  incidentsChannel: string;
  statusChannel: string;
}

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export class SlackError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
  ) {
    super(`Slack ${method} failed: ${code}`);
  }
}

const ResultSchema = z.looseObject({ ok: z.boolean(), error: z.string().optional() });
const PostedSchema = z.object({ channel: z.string(), ts: z.string() });
const PermalinkSchema = z.object({ permalink: z.string() });

export interface SlackClientOptions {
  token: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

export class SlackClient {
  private readonly fetch: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: SlackClientOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async postMessage(params: Record<string, string>): Promise<{ channel: string; ts: string }> {
    return PostedSchema.parse(await this.call("chat.postMessage", params));
  }

  async getPermalink(channel: string, ts: string): Promise<string> {
    const result = await this.call("chat.getPermalink", { channel, message_ts: ts });
    return PermalinkSchema.parse(result).permalink;
  }

  async deleteMessage(channel: string, ts: string): Promise<void> {
    await this.call("chat.delete", { channel, ts });
  }

  // Chat must never hold up an incident, so a rate limit is waited out once and then reported.
  private async call(method: string, params: Record<string, string>): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      const response = await this.fetch(`${BASE_URL}/${method}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params).toString(),
      });
      if (response.status === 429) {
        if (attempt > 1) throw new SlackError(method, "ratelimited");
        const retryAfter = Number(response.headers.get("retry-after"));
        await this.sleep(retryAfter > 0 ? retryAfter * 1000 : 1000);
        continue;
      }
      if (!response.ok) throw new SlackError(method, `HTTP ${response.status}`);
      const result = ResultSchema.parse(await response.json());
      if (!result.ok) throw new SlackError(method, result.error ?? "unknown_error");
      return result;
    }
  }
}

export interface PostedMessage {
  channel: string;
  ts: string;
  threadTs?: string;
  broadcast: boolean;
}

export interface SlackChannelOptions {
  config: SlackConfig;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  onPosted?: (message: PostedMessage) => void;
}

/**
 * Posts with chat.postMessage. A thread is named by the ts of its root message.
 *
 * A message for the thread and status goes, when incidents and status are one channel, as one
 * threaded reply with reply_broadcast, which the channel shows at top level too. With two
 * channels it is a threaded reply plus a top-level post in the status channel.
 */
export class SlackChannel implements ChatChannel {
  private readonly client: SlackClient;

  constructor(private readonly options: SlackChannelOptions) {
    this.client = new SlackClient({
      token: options.config.botToken,
      fetch: options.fetch,
      sleep: options.sleep,
    });
  }

  async post({ audience, text, threadRef }: ChatPost): Promise<{ threadRef: string }> {
    const { incidentsChannel, statusChannel } = this.options.config;
    if (audience === "incidents" || incidentsChannel === statusChannel) {
      const broadcast = audience === "incidents+status" && threadRef !== undefined;
      return this.send(incidentsChannel, text, threadRef, broadcast);
    }
    const [reply] = await Promise.all([
      this.send(incidentsChannel, text, threadRef, false),
      this.send(statusChannel, text, undefined, false),
    ]);
    return reply;
  }

  private async send(
    channel: string,
    text: string,
    threadTs: string | undefined,
    broadcast: boolean,
  ): Promise<{ threadRef: string }> {
    const params: Record<string, string> = {
      channel,
      text,
      unfurl_links: "false",
      unfurl_media: "false",
    };
    if (threadTs !== undefined) params.thread_ts = threadTs;
    if (broadcast) params.reply_broadcast = "true";
    const posted = await this.client.postMessage(params);
    this.options.onPosted?.({ channel: posted.channel, ts: posted.ts, threadTs, broadcast });
    return { threadRef: threadTs ?? posted.ts };
  }
}
