import { z } from "zod";
import type { NotionConfig } from "./notion";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().nonnegative().default(8787),
  SENTRY_WEBHOOK_SECRET: z
    .string({
      error: "SENTRY_WEBHOOK_SECRET is required. Copy .env.example to .env and set it.",
    })
    .min(1, "SENTRY_WEBHOOK_SECRET must not be empty."),
  FAKE_AGENT_STEP_MS: z.coerce.number().int().nonnegative().default(1500),
  SERVICES: z
    .string()
    .default("checkout-api,auth-api,worker")
    .transform((list) =>
      list
        .split(",")
        .map((service) => service.trim())
        .filter((service) => service.length > 0),
    ),
});

export interface Config {
  port: number;
  sentryWebhookSecret: string;
  fakeAgentStepMs: number;
  services: string[];
  notion?: NotionConfig;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid server config:\n${z.prettifyError(result.error)}`);
  }
  return {
    port: result.data.PORT,
    sentryWebhookSecret: result.data.SENTRY_WEBHOOK_SECRET,
    fakeAgentStepMs: result.data.FAKE_AGENT_STEP_MS,
    services: result.data.SERVICES,
    notion: loadNotionConfig(env),
  };
}

// An empty value counts as unset, so a copied .env.example with blank keys stays fake.
const optionalVar = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);
const NotionEnvSchema = z.object({
  NOTION_TOKEN: optionalVar,
  NOTION_PARENT_PAGE_ID: optionalVar,
});

/** The Notion group: both variables or neither. Scripts that need only Notion call this. */
export function loadNotionConfig(
  env: Record<string, string | undefined>,
): NotionConfig | undefined {
  const { NOTION_TOKEN: token, NOTION_PARENT_PAGE_ID: parentPageId } = NotionEnvSchema.parse(env);
  if (!token && !parentPageId) return undefined;
  if (!token) {
    throw new Error(
      "Invalid server config:\nNOTION_TOKEN is required when NOTION_PARENT_PAGE_ID is set.",
    );
  }
  if (!parentPageId) {
    throw new Error(
      "Invalid server config:\nNOTION_PARENT_PAGE_ID is required when NOTION_TOKEN is set.",
    );
  }
  return { token, parentPageId };
}
