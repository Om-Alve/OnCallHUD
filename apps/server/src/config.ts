import { z } from "zod";
import { DEFAULT_HANDLES, type Handles } from "./chat-text";
import type { DeepgramConfig } from "./deepgram";
import { DEFAULT_FAKE_TRANSCRIPT } from "./fakes";
import type { NotionConfig } from "./notion";
import type { SlackConfig } from "./slack";
import { DEFAULT_STATE_FILE } from "./state";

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
  SENTRY_AUTH_TOKEN: z.string().optional(),
  SENTRY_CLIENT_ID: z.string().optional(),
  SENTRY_INSTALLATION_ID: z.string().optional(),
  SENTRY_ORG: z.string().optional(),
  SENTRY_PROJECT: z.string().optional(),
  DEMO_APP_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.url("DEMO_APP_URL must be a URL such as http://localhost:8781.").optional(),
  ),
  DEMO_CRASH_COUNT: z.coerce.number().int().positive().default(12),
  DEMO_CRASH_SPREAD_MS: z.coerce.number().int().nonnegative().default(2000),
  STATE_FILE: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.string().default(DEFAULT_STATE_FILE),
  ),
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
  /** JSON file holding the next incident number across restarts. */
  stateFile: string;
  handles: Handles;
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
  slack?: SlackConfig;
  sentry?: SentryConfig;
  demoApp?: { url: string; crashes: number; spreadMs: number };
  voice: VoiceConfig;
}

/** The integration's installation; the server mints its own 8-hour tokens with the client secret. */
export interface SentryInstallationAuth {
  clientId: string;
  clientSecret: string;
  installationId: string;
}
export type SentryAuth = { token: string } | SentryInstallationAuth;

export interface SentryConfig {
  auth: SentryAuth;
  org: string;
  project: string;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid server config:\n${z.prettifyError(result.error)}`);
  }
  const data = result.data;
  const anthropic = credentialGroup(data, ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"] as const);
  const github = credentialGroup(data, ["GITHUB_REPO", "GITHUB_TOKEN"] as const);
  const sentry = loadSentryConfig(data);
  return {
    port: result.data.PORT,
    sentryWebhookSecret: result.data.SENTRY_WEBHOOK_SECRET,
    fakeAgentStepMs: result.data.FAKE_AGENT_STEP_MS,
    services: result.data.SERVICES,
    stateFile: data.STATE_FILE,
    handles: loadHandles(env),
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
    slack: loadSlackConfig(env),
    ...(sentry && { sentry }),
    ...(data.DEMO_APP_URL && {
      demoApp: {
        url: data.DEMO_APP_URL,
        crashes: data.DEMO_CRASH_COUNT,
        spreadMs: data.DEMO_CRASH_SPREAD_MS,
      },
    }),
    voice: loadVoiceConfig(env),
  };
}

type SentryEnvKey =
  | "SENTRY_AUTH_TOKEN"
  | "SENTRY_CLIENT_ID"
  | "SENTRY_INSTALLATION_ID"
  | "SENTRY_WEBHOOK_SECRET"
  | "SENTRY_ORG"
  | "SENTRY_PROJECT";

/**
 * The Sentry API group: SENTRY_ORG and SENTRY_PROJECT with either SENTRY_AUTH_TOKEN or the
 * installation (SENTRY_CLIENT_ID, SENTRY_INSTALLATION_ID and the client secret in
 * SENTRY_WEBHOOK_SECRET), or none of it. demo:reset calls this too.
 */
export function loadSentryConfig(
  env: Partial<Record<SentryEnvKey, string>>,
): SentryConfig | undefined {
  if (env.SENTRY_AUTH_TOKEN) {
    const group = credentialGroup(env, [
      "SENTRY_AUTH_TOKEN",
      "SENTRY_ORG",
      "SENTRY_PROJECT",
    ] as const);
    if (!group) return undefined;
    return {
      auth: { token: group.SENTRY_AUTH_TOKEN },
      org: group.SENTRY_ORG,
      project: group.SENTRY_PROJECT,
    };
  }
  const group = credentialGroup(env, [
    "SENTRY_CLIENT_ID",
    "SENTRY_INSTALLATION_ID",
    "SENTRY_ORG",
    "SENTRY_PROJECT",
  ] as const);
  if (!group) return undefined;
  if (!env.SENTRY_WEBHOOK_SECRET) {
    throw new Error(
      "Invalid server config: SENTRY_WEBHOOK_SECRET, the integration's client secret, must be set together with SENTRY_CLIENT_ID.",
    );
  }
  return {
    auth: {
      clientId: group.SENTRY_CLIENT_ID,
      clientSecret: env.SENTRY_WEBHOOK_SECRET,
      installationId: group.SENTRY_INSTALLATION_ID,
    },
    org: group.SENTRY_ORG,
    project: group.SENTRY_PROJECT,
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

const SlackEnvSchema = z.object({
  SLACK_BOT_TOKEN: optionalVar,
  SLACK_INCIDENTS_CHANNEL: optionalVar,
  SLACK_STATUS_CHANNEL: optionalVar,
});

/** The Slack group: all three variables or none. Scripts that need only Slack call this. */
export function loadSlackConfig(env: Record<string, string | undefined>): SlackConfig | undefined {
  const parsed = SlackEnvSchema.parse(env);
  const {
    SLACK_BOT_TOKEN: botToken,
    SLACK_INCIDENTS_CHANNEL: incidentsChannel,
    SLACK_STATUS_CHANNEL: statusChannel,
  } = parsed;
  if (botToken && incidentsChannel && statusChannel) {
    return { botToken, incidentsChannel, statusChannel };
  }
  const names = Object.keys(SlackEnvSchema.shape) as (keyof typeof parsed)[];
  const set = names.filter((name) => parsed[name] !== undefined);
  if (set.length === 0) return undefined;
  const missing = names.filter((name) => parsed[name] === undefined);
  const verb = (list: string[]) => (list.length === 1 ? "is" : "are");
  throw new Error(
    `Invalid server config:\n${missing.join(" and ")} ${verb(missing)} required when ${set.join(" and ")} ${verb(set)} set.`,
  );
}

const HandlesEnvSchema = z.object({ ONCALL_HANDLE: optionalVar, BACKUP_HANDLE: optionalVar });

/** The names chat messages use; each falls back to the spec's demo handle when unset. */
export function loadHandles(env: Record<string, string | undefined>): Handles {
  const { ONCALL_HANDLE, BACKUP_HANDLE } = HandlesEnvSchema.parse(env);
  return {
    onCall: ONCALL_HANDLE ?? DEFAULT_HANDLES.onCall,
    backup: BACKUP_HANDLE ?? DEFAULT_HANDLES.backup,
  };
}

export interface VoiceConfig {
  deepgram?: DeepgramConfig;
  /** What the fake transcriber hears; an empty string makes it fail. */
  fakeTranscript: string;
}

const VoiceEnvSchema = z.object({ DEEPGRAM_API_KEY: optionalVar, DEEPGRAM_MODEL: optionalVar });

/** The Deepgram group is DEEPGRAM_API_KEY alone; DEEPGRAM_MODEL only overrides the model. */
export function loadVoiceConfig(env: Record<string, string | undefined>): VoiceConfig {
  const { DEEPGRAM_API_KEY: apiKey, DEEPGRAM_MODEL: model } = VoiceEnvSchema.parse(env);
  if (model && !apiKey) {
    throw new Error(
      "Invalid server config:\nDEEPGRAM_API_KEY is required when DEEPGRAM_MODEL is set.",
    );
  }
  // FAKE_TRANSCRIPT is read raw: set to "" it is meaningful, not unset.
  const fakeTranscript = env.FAKE_TRANSCRIPT ?? DEFAULT_FAKE_TRANSCRIPT;
  return {
    ...(apiKey ? { deepgram: { apiKey, model: model ?? "nova-3" } } : {}),
    fakeTranscript,
  };
}
