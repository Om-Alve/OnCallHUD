import type { Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { AgentModel } from "./agent";

type Effort = "low" | "medium" | "high";

export interface ClaudeModelOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  effort: Effort;
}

const PROVIDER = "oncall-anthropic";

/** Claude through the Anthropic Messages API, as one hand-written model on a provider of its own. */
export function claudeModel(options: ClaudeModelOptions): AgentModel {
  const baseUrl = options.baseUrl ?? "https://api.anthropic.com";
  // Written out rather than taken from pi-ai's catalog, whose Claude entries add betas and per-message
  // effort markers and are pinned to api.anthropic.com.
  const model: Model<"anthropic-messages"> = {
    id: options.model,
    name: options.model,
    api: "anthropic-messages",
    provider: PROVIDER,
    baseUrl,
    // No `thinking` field is sent; the effort goes in output_config below.
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 16_000,
  };
  const models = createModels();
  models.setProvider(
    createProvider({
      id: PROVIDER,
      baseUrl,
      // Azure's Anthropic endpoint takes the key in x-api-key, which is what apiKey sends.
      auth: {
        apiKey: {
          name: "ANTHROPIC_API_KEY",
          resolve: async () => ({ auth: { apiKey: options.apiKey }, source: "explicit" }),
        },
      },
      models: [model],
      api: anthropicMessagesApi(),
    }),
  );
  const effort = defineExtension({
    name: "anthropic-effort",
    hooks: [
      hook(GenerationTask, {
        beforeProviderRequest: ({ model, payload }) =>
          model.api === "anthropic-messages"
            ? {
                payload: {
                  ...(payload as Record<string, unknown>),
                  output_config: { effort: options.effort },
                },
              }
            : undefined,
      }),
    ],
  });
  return { models, ref: { provider: PROVIDER, modelId: options.model }, extension: effort };
}
