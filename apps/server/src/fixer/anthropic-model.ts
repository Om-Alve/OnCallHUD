import Anthropic from "@anthropic-ai/sdk";
import type { Model, ModelReply } from "./agent";

export type Effort = "low" | "medium" | "high";

export interface AnthropicModelOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  effort?: Effort;
  maxTokens?: number;
}

export class AnthropicModel implements Model {
  private readonly client: Anthropic;

  constructor(private readonly options: AnthropicModelOptions) {
    // Azure's Anthropic endpoint takes the key in x-api-key, which is what apiKey sends.
    this.client = new Anthropic({
      apiKey: options.apiKey,
      ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      maxRetries: 2,
    });
  }

  async next(input: Parameters<Model["next"]>[0]): Promise<ModelReply> {
    const response = await this.client.messages.create(
      {
        model: this.options.model,
        max_tokens: this.options.maxTokens ?? 16_000,
        system: input.system,
        tools: input.tools,
        messages: input.messages,
        output_config: { effort: this.options.effort ?? "low" },
        cache_control: { type: "ephemeral" },
      },
      { signal: input.signal },
    );
    return {
      content: response.content,
      stop_reason: response.stop_reason,
      usage: {
        input: response.usage.input_tokens,
        cacheRead: response.usage.cache_read_input_tokens ?? 0,
        output: response.usage.output_tokens,
      },
    };
  }
}
