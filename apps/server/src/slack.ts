import { z } from "zod";
import type { ChatChannel, ChatPost, ChatTarget } from "./ports";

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

interface PendingReply {
  broadcast: boolean;
  result: Promise<{ threadRef: string }>;
}

/**
 * Posts with chat.postMessage. A thread is named by the ts of its root message.
 *
 * When incidents and status are one channel, the incident service's threaded "incidents" post
 * and its top-level "status" post of the same text would show the update twice. Here the
 * threaded reply is sent with reply_broadcast instead, so the channel shows it once at top level
 * and once in the thread, and the status post is dropped.
 */
export class SlackChannel implements ChatChannel {
  private readonly client: SlackClient;
  private readonly pendingReplies = new Map<string, PendingReply>();

  constructor(private readonly options: SlackChannelOptions) {
    this.client = new SlackClient({
      token: options.config.botToken,
      fetch: options.fetch,
      sleep: options.sleep,
    });
  }

  private get sameChannel(): boolean {
    return this.options.config.incidentsChannel === this.options.config.statusChannel;
  }

  async post({ channel, text, threadRef }: ChatPost): Promise<{ threadRef: string }> {
    if (this.sameChannel && channel === "status") {
      const pending = this.pendingReplies.get(text);
      if (pending) {
        pending.broadcast = true;
        return pending.result;
      }
    }
    if (this.sameChannel && threadRef !== undefined) return this.deferReply(text, threadRef);
    return this.send(channel, text, threadRef, false);
  }

  // The incident service sends the status post in the same tick as the threaded reply, so one
  // macrotask is enough for it to arrive and mark the reply as a broadcast.
  private deferReply(text: string, threadRef: string): Promise<{ threadRef: string }> {
    const pending: PendingReply = {
      broadcast: false,
      result: new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
        this.pendingReplies.delete(text);
        return this.send("incidents", text, threadRef, pending.broadcast);
      }),
    };
    this.pendingReplies.set(text, pending);
    return pending.result;
  }

  private async send(
    target: ChatTarget,
    text: string,
    threadTs: string | undefined,
    broadcast: boolean,
  ): Promise<{ threadRef: string }> {
    const channel =
      target === "incidents"
        ? this.options.config.incidentsChannel
        : this.options.config.statusChannel;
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
