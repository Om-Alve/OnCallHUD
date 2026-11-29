import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_MAX_AGENTS,
  DEFAULT_WATCH_GRACE_MS,
  DEFAULT_WATCH_MS,
  SECRET_PATTERN,
} from "@oncall-hud/protocol";
import { z } from "zod";
import { DEFAULT_HANDLES, type Handles } from "./chat-text";
import type { DeepgramConfig } from "./deepgram";
import { DEFAULT_FAKE_TRANSCRIPT, FAKE_REPOSITORY } from "./fakes";
import type { AcceptMode, GitHubAuth } from "./github";
import type { NotionConfig } from "./notion";
import { type Repositories, repositories } from "./repositories";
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

function invalid(message: string): Error {
  return new Error(`Invalid server config:\n${message}`);
}

function parseEnv<S extends z.ZodType>(schema: S, env: Env): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) throw invalid(z.prettifyError(result.error));
  return result.data;
}

function requiredWhen(missing: readonly string[], set: readonly string[]): Error {
  const verb = (list: readonly string[]) => (list.length === 1 ? "is" : "are");
  return invalid(
    `${listInWords(missing)} ${verb(missing)} required when ${listInWords(set)} ${verb(set)} set.`,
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

const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

const EnvSchema = z.object({
  PORT: z.coerce.number().int().nonnegative().default(8787),
  SENTRY_WEBHOOK_SECRET: z
    .string({
      error: "SENTRY_WEBHOOK_SECRET is required. Copy .env.example to .env and set it.",
    })
    .min(1, "SENTRY_WEBHOOK_SECRET must not be empty."),
  OWNER_SECRET: z
    .string({
      error:
        "OWNER_SECRET is required: it approves the pairing of a pair of glasses and revokes one. Generate it with `openssl rand -hex 32` and set it in .env.",
    })
    .regex(
      SECRET_PATTERN,
      "OWNER_SECRET must be 32 to 256 letters, digits, - or _. Generate it with `openssl rand -hex 32`.",
    ),
  DEVICES_FILE: z.preprocess(unsetIfBlank, z.string().optional()),
  SERVER_URL: z.preprocess(
    unsetIfBlank,
    z
      .url({
        protocol: /^https?$/,
        error:
          "SERVER_URL must be the address a phone reaches this server at, such as https://my-server.my-tailnet.ts.net:8787.",
      })
      .transform((url) => new URL(url).origin)
      .optional(),
  ),
  FAKE_AGENT_STEP_MS: z.coerce.number().int().nonnegative().default(1500),
  FAKE_RETEST_MS: z.preprocess(unsetIfBlank, z.coerce.number().int().nonnegative().optional()),
  ANTHROPIC_BASE_URL: z.preprocess(unsetIfBlank, z.string().optional()),
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  FIXER_MAX_TURNS: z.coerce.number().int().positive().default(80),
  FIXER_BUDGET_MS: z.coerce.number().int().positive().default(900_000),
  GITHUB_REPO: z.preprocess(unsetIfBlank, z.string().optional()),
  ACCEPT_MODE: z.enum(["merge", "ready"]).default("merge"),
  DEMO_APP_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .transform((list) => list.split(",").map((url) => url.trim()))
      .pipe(
        z
          .array(z.url("DEMO_APP_URL must be a URL such as http://localhost:8781."))
          .min(1)
          .max(2, "DEMO_APP_URL takes at most two URLs: checkout-api's, then inventory-api's."),
      )
      .optional(),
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
  MAX_AGENTS: z.preprocess(
    unsetIfBlank,
    z.coerce
      .number()
      .int("MAX_AGENTS must be a whole number.")
      .min(1, "MAX_AGENTS must be at least 1.")
      .default(DEFAULT_MAX_AGENTS),
  ),
  WATCH_MS: z.preprocess(
    unsetIfBlank,
    z.coerce
      .number()
      .int("WATCH_MS must be a whole number of milliseconds.")
      .positive("WATCH_MS must be more than 0.")
      .default(DEFAULT_WATCH_MS),
  ),
  WATCH_GRACE_MS: z.preprocess(
    unsetIfBlank,
    z.coerce
      .number()
      .int("WATCH_GRACE_MS must be a whole number of milliseconds.")
      .nonnegative("WATCH_GRACE_MS must not be negative.")
      .default(DEFAULT_WATCH_GRACE_MS),
  ),
});

export interface Config {
  port: number;
  sentryWebhookSecret: string;
  /** Approves pairings and revokes devices on /owner/api/*; never accepted on /api or /ws/hud. */
  ownerSecret: string;
  /** JSON file holding the paired devices: names and token hashes. */
  devicesFile: string;
  /** Where a phone reaches this server. With it, chat messages link to the phone page. */
  serverUrl?: string;
  fakeAgentStepMs: number;
  /** How long a fake re-test takes; FAKE_AGENT_STEP_MS unless FAKE_RETEST_MS is set. */
  fakeRetestMs: number;
  /** The services the server watches, which standby counts: the Sentry projects. */
  services: string[];
  /** JSON file holding the open incidents and the next incident number across restarts. */
  stateFile: string;
  /** The repositories the fixes go to: those of GITHUB_REPO, or the fake one alone. */
  repositories: Repositories;
  /** At most this many agents diagnose at once. */
  maxAgents: number;
  /** How long the error rate is watched after a merge, and how much of its start is not counted. */
  watch: { ms: number; graceMs: number };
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
  github?: GitHubConfig;
  slack?: SlackConfig;
  sentry?: SentryConfig;
  /** The Sentry projects whose issues open incidents: SENTRY_PROJECT and those GITHUB_REPO names. */
  sentryProjects: string[];
  /** Polling Sentry's issue list; present when the Sentry group is set and SENTRY_POLL is not off. */
  sentryPoll?: { intervalMs: number };
  /** The demo apps the trigger crashes: checkout-api at `url`, inventory-api at `inventoryUrl`. */
  demoApp?: { url: string; inventoryUrl?: string; crashes: number; spreadMs: number };
  voice: VoiceConfig;
}

export interface GitHubConfig {
  /** The default repository: the first of GITHUB_REPO. */
  repo: string;
  /** The repository of each Sentry project that GITHUB_REPO gives one of its own. */
  repoByProject: ReadonlyMap<string, string>;
  auth: GitHubAuth;
  acceptMode: AcceptMode;
}

/**
 * GITHUB_REPO: one repository as owner/name, or several separated by commas. The first is the
 * default one. Each later one takes the incidents of the Sentry project named like the repository,
 * or of the project written before it, as in project=owner/name.
 */
export function parseGitHubRepos(value: string): {
  repo: string;
  repoByProject: Map<string, string>;
} {
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [first = "", second, ...rest] = entry.split("=").map((part) => part.trim());
      const repo = second ?? first;
      if (rest.length > 0 || first === "" || !REPO_PATTERN.test(repo)) {
        throw invalid(
          `GITHUB_REPO must look like owner/name, or project=owner/name after the first, got ${JSON.stringify(entry)}.`,
        );
      }
      return { repo, project: second === undefined ? undefined : first };
    });
  const [main, ...others] = entries;
  if (!main) throw invalid("GITHUB_REPO must look like owner/name.");
  const repoByProject = new Map<string, string>();
  for (const { repo, project = repo.split("/")[1] ?? repo } of [
    ...(main.project === undefined ? [] : [main]),
    ...others,
  ]) {
    if (repoByProject.has(project)) {
      throw invalid(`GITHUB_REPO names the project ${project} twice.`);
    }
    repoByProject.set(project, repo);
  }
  return { repo: main.repo, repoByProject };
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
  const data = parseEnv(EnvSchema, env);
  if (data.WATCH_GRACE_MS >= data.WATCH_MS) {
    throw invalid(
      `WATCH_GRACE_MS (${data.WATCH_GRACE_MS}) must be less than WATCH_MS (${data.WATCH_MS}).`,
    );
  }
  const anthropic = credentialGroup(env, ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"] as const);
  const github = loadGitHubConfig(env);
  const sentry = loadSentryConfig(env);
  const repoByProject = github?.repoByProject ?? new Map<string, string>();
  const sentryProjects = [
    ...new Set([...(sentry ? [sentry.project] : []), ...repoByProject.keys()]),
  ];
  return {
    port: data.PORT,
    sentryWebhookSecret: data.SENTRY_WEBHOOK_SECRET,
    ownerSecret: data.OWNER_SECRET,
    devicesFile: data.DEVICES_FILE ?? join(dirname(data.STATE_FILE), "devices.json"),
    ...(data.SERVER_URL && { serverUrl: data.SERVER_URL }),
    fakeAgentStepMs: data.FAKE_AGENT_STEP_MS,
    fakeRetestMs: data.FAKE_RETEST_MS ?? data.FAKE_AGENT_STEP_MS,
    services: sentryProjects,
    stateFile: data.STATE_FILE,
    repositories: repositories(github?.repo ?? FAKE_REPOSITORY, repoByProject),
    sentryProjects,
    maxAgents: data.MAX_AGENTS,
    watch: { ms: data.WATCH_MS, graceMs: data.WATCH_GRACE_MS },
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
    ...(github && { github }),
    slack: loadSlackConfig(env),
    ...(sentry && { sentry }),
    ...(sentry &&
      data.SENTRY_POLL === "on" && { sentryPoll: { intervalMs: data.SENTRY_POLL_INTERVAL_MS } }),
    ...(data.DEMO_APP_URL && {
      demoApp: {
        url: data.DEMO_APP_URL[0] ?? "",
        ...(data.DEMO_APP_URL[1] ? { inventoryUrl: data.DEMO_APP_URL[1] } : {}),
        crashes: data.DEMO_CRASH_COUNT,
        spreadMs: data.DEMO_CRASH_SPREAD_MS,
      },
    }),
    voice: loadVoiceConfig(env),
  };
}

const GITHUB_APP_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY_FILE",
  "GITHUB_APP_INSTALLATION_ID",
] as const;

/**
 * The GitHub group: GITHUB_REPO with either the GitHub App (GITHUB_APP_ID,
 * GITHUB_APP_PRIVATE_KEY_FILE, GITHUB_APP_INSTALLATION_ID) or GITHUB_TOKEN, or none of it. The App
 * wins when both are set. demo:reset calls this too.
 */
export function loadGitHubConfig(env: Env): GitHubConfig | undefined {
  const acceptMode = parseEnv(
    EnvSchema.pick({ GITHUB_REPO: true, ACCEPT_MODE: true }),
    env,
  ).ACCEPT_MODE;
  if (GITHUB_APP_KEYS.some((key) => trimmed(env[key]) !== undefined)) {
    const group = credentialGroup(env, ["GITHUB_REPO", ...GITHUB_APP_KEYS] as const);
    if (!group) return undefined;
    for (const key of ["GITHUB_APP_ID", "GITHUB_APP_INSTALLATION_ID"] as const) {
      if (!/^\d+$/.test(group[key])) {
        throw invalid(`${key} must be a number, got ${group[key]}.`);
      }
    }
    return {
      ...parseGitHubRepos(group.GITHUB_REPO),
      auth: {
        appId: group.GITHUB_APP_ID,
        privateKey: readPrivateKey(group.GITHUB_APP_PRIVATE_KEY_FILE),
        installationId: group.GITHUB_APP_INSTALLATION_ID,
      },
      acceptMode,
    };
  }
  const group = credentialGroup(env, ["GITHUB_REPO", "GITHUB_TOKEN"] as const);
  return (
    group && {
      ...parseGitHubRepos(group.GITHUB_REPO),
      auth: { token: group.GITHUB_TOKEN },
      acceptMode,
    }
  );
}

/** Reads the App's PEM key. Errors name the file, never its contents. */
function readPrivateKey(file: string): KeyObject {
  let pem: string;
  try {
    pem = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unreadable";
    throw invalid(`GITHUB_APP_PRIVATE_KEY_FILE ${file} cannot be read (${code}).`);
  }
  try {
    return createPrivateKey(pem);
  } catch {
    throw invalid(`GITHUB_APP_PRIVATE_KEY_FILE ${file} is not a PEM private key.`);
  }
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

/** The names chat messages use; each falls back to a demo handle when unset. */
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
  const model = trimmed(env.DEEPGRAM_MODEL);
  if (model !== undefined && !group) throw requiredWhen(["DEEPGRAM_API_KEY"], ["DEEPGRAM_MODEL"]);
  // FAKE_TRANSCRIPT is read raw: set to "" it is meaningful, not unset.
  const fakeTranscript = env.FAKE_TRANSCRIPT ?? DEFAULT_FAKE_TRANSCRIPT;
  return {
    ...(group ? { deepgram: { apiKey: group.DEEPGRAM_API_KEY, model: model ?? "nova-3" } } : {}),
    fakeTranscript,
  };
}
