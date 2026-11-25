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
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  ANTHROPIC_BASE_URL: z.string().optional(),
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  FIXER_MAX_TURNS: z.coerce.number().int().positive().default(8),
  FIXER_BUDGET_MS: z.coerce.number().int().positive().default(90_000),
  GITHUB_REPO: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "GITHUB_REPO must look like owner/name.")
    .optional(),
  GITHUB_TOKEN: z.string().optional(),
  ACCEPT_MODE: z.enum(["merge", "ready"]).default("merge"),
});

/** Returns the group when all of it is set, undefined when none is, and throws on a partial group. */
function credentialGroup<K extends string>(
  env: Partial<Record<K, string>>,
  keys: readonly K[],
): Record<K, string> | undefined {
  const missing = keys.filter((key) => !env[key]);
  if (missing.length === keys.length) return undefined;
  if (missing.length > 0) {
    throw new Error(
      `Invalid server config: ${missing.join(", ")} must be set together with ${keys
        .filter((key) => env[key])
        .join(", ")}.`,
    );
  }
  return env as Record<K, string>;
}

export interface Config {
  port: number;
  sentryWebhookSecret: string;
  fakeAgentStepMs: number;
  services: string[];
  notion?: NotionConfig;
  anthropic?: {
    apiKey: string;
    model: string;
    baseUrl?: string;
    effort: "low" | "medium" | "high";
    maxTurns: number;
    budgetMs: number;
  };
  github?: { repo: string; token: string; acceptMode: "merge" | "ready" };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid server config:\n${z.prettifyError(result.error)}`);
  }
  const data = result.data;
  const anthropic = credentialGroup(data, ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"] as const);
  const github = credentialGroup(data, ["GITHUB_REPO", "GITHUB_TOKEN"] as const);
  return {
    port: result.data.PORT,
    sentryWebhookSecret: result.data.SENTRY_WEBHOOK_SECRET,
    fakeAgentStepMs: result.data.FAKE_AGENT_STEP_MS,
    services: result.data.SERVICES,
    notion: loadNotionConfig(env),
    ...(anthropic && {
      anthropic: {
        apiKey: anthropic.ANTHROPIC_API_KEY,
        model: anthropic.ANTHROPIC_MODEL,
        ...(data.ANTHROPIC_BASE_URL ? { baseUrl: data.ANTHROPIC_BASE_URL } : {}),
        effort: data.ANTHROPIC_EFFORT,
        maxTurns: data.FIXER_MAX_TURNS,
        budgetMs: data.FIXER_BUDGET_MS,
      },
    }),
    ...(github && {
      github: {
        repo: github.GITHUB_REPO,
        token: github.GITHUB_TOKEN,
        acceptMode: data.ACCEPT_MODE,
      },
    }),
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
