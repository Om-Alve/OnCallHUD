import { HUD_TOKEN_PATTERN } from "@oncall-hud/protocol";
import { z } from "zod";
import { DEFAULT_HANDLES, type Handles } from "./chat-text";
import type { DeepgramConfig } from "./deepgram";
import { DEFAULT_FAKE_TRANSCRIPT } from "./fakes";
import type { NotionConfig } from "./notion";
import { DEFAULT_POLL_INTERVAL_MS } from "./sentry-poller";
import type { SlackConfig } from "./slack";
import { DEFAULT_STATE_FILE } from "./state";

type Env = Record<string, string | undefined>;

// An empty value counts as unset, so a copied .env.example with blank keys stays fake.
function trimmed(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function unsetIfBlank(value: unknown): unknown {
  return typeof value === "string" ? trimmed(value) : value;
}

function listInWords(items: readonly string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function requiredWhen(missing: readonly string[], set: readonly string[]): Error {
  const verb = (list: readonly string[]) => (list.length === 1 ? "is" : "are");
  return new Error(
    `Invalid server config:\n${listInWords(missing)} ${verb(missing)} required when ${listInWords(set)} ${verb(set)} set.`,
  );
}

/**
 * The one rule for an optional credential group: all of its variables or none of them. Returns
 * the trimmed values, undefined when none is set, and throws naming what is missing otherwise.
 */
function credentialGroup<K extends string>(
  env: Env,
  keys: readonly K[],
): Record<K, string> | undefined {
  const values = Object.fromEntries(keys.map((key) => [key, trimmed(env[key])])) as Record<
    K,
    string | undefined
  >;
  const set = keys.filter((key) => values[key] !== undefined);
  if (set.length === 0) return undefined;
  const missing = keys.filter((key) => values[key] === undefined);
  if (missing.length > 0) throw requiredWhen(missing, set);
  return values as Record<K, string>;
}

/** A variable that only modifies a group, such as a model override, needs the group present. */
function onlyWithGroup(env: Env, key: string, group: readonly string[], present: boolean): void {
  if (trimmed(env[key]) !== undefined && !present) throw requiredWhen(group, [key]);
}

const EnvSchema = z.object({
  PORT: z.coerce.number().int().nonnegative().default(8787),
  SENTRY_WEBHOOK_SECRET: z
    .string({
      error: "SENTRY_WEBHOOK_SECRET is required. Copy .env.example to .env and set it.",
    })
    .min(1, "SENTRY_WEBHOOK_SECRET must not be empty."),
  HUD_TOKEN: z
    .string({
      error:
        "HUD_TOKEN is required: the secret the glasses plugin presents on /ws/hud and /api. Generate one with `openssl rand -hex 32` and set it in .env.",
    })
    .regex(
      HUD_TOKEN_PATTERN,
      "HUD_TOKEN must be at least 32 letters, digits, - or _. Generate one with `openssl rand -hex 32`.",
    ),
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
  ANTHROPIC_BASE_URL: z.preprocess(unsetIfBlank, z.string().optional()),
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  FIXER_MAX_TURNS: z.coerce.number().int().positive().default(8),
  FIXER_BUDGET_MS: z.coerce.number().int().positive().default(90_000),
  GITHUB_REPO: z.preprocess(
    unsetIfBlank,
    z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/, "GITHUB_REPO must look like owner/name.")
      .optional(),
  ),
  ACCEPT_MODE: z.enum(["merge", "ready"]).default("merge"),
  DEMO_APP_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.url("DEMO_APP_URL must be a URL such as http://localhost:8781.").optional(),
  ),
  DEMO_CRASH_COUNT: z.coerce.number().int().positive().default(12),
  DEMO_CRASH_SPREAD_MS: z.coerce.number().int().nonnegative().default(2000),
  STATE_FILE: z.preprocess(unsetIfBlank, z.string().default(DEFAULT_STATE_FILE)),
  SENTRY_POLL: z.preprocess(unsetIfBlank, z.enum(["on", "off"]).default("on")),
  SENTRY_POLL_INTERVAL_MS: z.preprocess(
    unsetIfBlank,
    z.coerce
      .number()
      .int()
      .min(500, "SENTRY_POLL_INTERVAL_MS must be at least 500.")
      .default(DEFAULT_POLL_INTERVAL_MS),
  ),
});

export interface Config {
  port: number;
  sentryWebhookSecret: string;
  /** The shared secret the paired plugin presents; required on /ws/hud and every /api route. */
  hudToken: string;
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
  /** Polling Sentry's issue list; present when the Sentry group is set and SENTRY_POLL is not off. */
  sentryPoll?: { intervalMs: number };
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

export function loadConfig(env: Env): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid server config:\n${z.prettifyError(result.error)}`);
  }
  const data = result.data;
  const anthropic = credentialGroup(env, ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"] as const);
  const github = credentialGroup(env, ["GITHUB_REPO", "GITHUB_TOKEN"] as const);
  const sentry = loadSentryConfig(env);
  return {
    port: result.data.PORT,
    sentryWebhookSecret: result.data.SENTRY_WEBHOOK_SECRET,
    hudToken: data.HUD_TOKEN,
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
        // Checked against the owner/name pattern by EnvSchema.
        repo: github.GITHUB_REPO,
        token: github.GITHUB_TOKEN,
        acceptMode: data.ACCEPT_MODE,
      },
    }),
    slack: loadSlackConfig(env),
    ...(sentry && { sentry }),
    ...(sentry &&
      data.SENTRY_POLL === "on" && { sentryPoll: { intervalMs: data.SENTRY_POLL_INTERVAL_MS } }),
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

/**
 * The Sentry API group: SENTRY_ORG and SENTRY_PROJECT with either SENTRY_AUTH_TOKEN or the
 * installation (SENTRY_CLIENT_ID, SENTRY_INSTALLATION_ID and the client secret in
 * SENTRY_WEBHOOK_SECRET), or none of it. demo:reset calls this too.
 */
export function loadSentryConfig(env: Env): SentryConfig | undefined {
  if (trimmed(env.SENTRY_AUTH_TOKEN) !== undefined) {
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
  // The integration's client secret, which also signs the webhooks, so the server always has it.
  const clientSecret = trimmed(env.SENTRY_WEBHOOK_SECRET);
  if (!clientSecret) throw requiredWhen(["SENTRY_WEBHOOK_SECRET"], ["SENTRY_CLIENT_ID"]);
  return {
    auth: {
      clientId: group.SENTRY_CLIENT_ID,
      clientSecret,
      installationId: group.SENTRY_INSTALLATION_ID,
    },
    org: group.SENTRY_ORG,
    project: group.SENTRY_PROJECT,
  };
}

/** The Notion group: both variables or neither. Scripts that need only Notion call this. */
export function loadNotionConfig(env: Env): NotionConfig | undefined {
  const group = credentialGroup(env, ["NOTION_TOKEN", "NOTION_PARENT_PAGE_ID"] as const);
  return group && { token: group.NOTION_TOKEN, parentPageId: group.NOTION_PARENT_PAGE_ID };
}

/** The Slack group: all three variables or none. Scripts that need only Slack call this. */
export function loadSlackConfig(env: Env): SlackConfig | undefined {
  const group = credentialGroup(env, [
    "SLACK_BOT_TOKEN",
    "SLACK_INCIDENTS_CHANNEL",
    "SLACK_STATUS_CHANNEL",
  ] as const);
  return (
    group && {
      botToken: group.SLACK_BOT_TOKEN,
      incidentsChannel: group.SLACK_INCIDENTS_CHANNEL,
      statusChannel: group.SLACK_STATUS_CHANNEL,
    }
  );
}

/** The names chat messages use; each falls back to the spec's demo handle when unset. */
export function loadHandles(env: Env): Handles {
  return {
    onCall: trimmed(env.ONCALL_HANDLE) ?? DEFAULT_HANDLES.onCall,
    backup: trimmed(env.BACKUP_HANDLE) ?? DEFAULT_HANDLES.backup,
  };
}

export interface VoiceConfig {
  deepgram?: DeepgramConfig;
  /** What the fake transcriber hears; an empty string makes it fail. */
  fakeTranscript: string;
}

/** The Deepgram group is DEEPGRAM_API_KEY alone; DEEPGRAM_MODEL only overrides the model. */
export function loadVoiceConfig(env: Env): VoiceConfig {
  const group = credentialGroup(env, ["DEEPGRAM_API_KEY"] as const);
  onlyWithGroup(env, "DEEPGRAM_MODEL", ["DEEPGRAM_API_KEY"], group !== undefined);
  const model = trimmed(env.DEEPGRAM_MODEL);
  // FAKE_TRANSCRIPT is read raw: set to "" it is meaningful, not unset.
  const fakeTranscript = env.FAKE_TRANSCRIPT ?? DEFAULT_FAKE_TRANSCRIPT;
  return {
    ...(group ? { deepgram: { apiKey: group.DEEPGRAM_API_KEY, model: model ?? "nova-3" } } : {}),
    fakeTranscript,
  };
}
