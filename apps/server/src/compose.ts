// The only place that picks fake or real adapters. A port is real only when its whole
// credential group is present; a partial group is a startup error naming the missing variable.
import type { Config } from "./config";
import { DeepgramTranscriber } from "./deepgram";
import {
  FakeChatChannel,
  FakeIncidentLog,
  FakeMetrics,
  FakeRepository,
  FakeRunbooks,
  FakeSourceControl,
  FakeTranscriber,
  FakeWorkshop,
} from "./fakes";
import { createWorkshop } from "./fixer";
import { GitHubSourceControl } from "./github";
import type { Logger } from "./incident-service";
import { type NotionAdapters, notionAdapters } from "./notion";
import type { ChatChannel, IncidentLog, Metrics, Ports, Runbooks, Transcriber } from "./ports";
import { SentryApi, SentryMetrics } from "./sentry-api";
import {
  type AlertSource,
  alertSources,
  FakeAlertSource,
  SentryIssuePoller,
} from "./sentry-poller";
import { SlackChannel } from "./slack";
import { fakeRepositoryFile } from "./state";
import { routedWorkshop, type Workshop } from "./workshop";

interface Chosen<T> {
  adapter: string;
  port: T;
  /** A check that the adapter can work, awaited before the server starts. */
  ready?: () => Promise<void>;
}

export interface BuiltPorts extends Ports {
  /** Opens incidents beside the webhook; main starts it once the incident service exists. */
  alertSource: AlertSource;
  /** Rejects with the first adapter's reason when one cannot work. */
  ready(): Promise<void>;
}

function workshop(
  config: Config,
  log: Logger,
  github: ReadonlyMap<string, GitHubSourceControl> | undefined,
  repository: FakeRepository,
): Chosen<Workshop> {
  const { anthropic } = config;
  if (!anthropic || !config.github || !github) {
    return {
      adapter: "fake",
      port: new FakeWorkshop({
        repository,
        stepMs: config.fakeAgentStepMs,
        retestMs: config.fakeRetestMs,
      }),
    };
  }
  const workshops = new Map(
    [...github].map(([repo, client]) => [
      repo,
      createWorkshop({ anthropic, github: { repo } }, { github: client, log }),
    ]),
  );
  return { adapter: "claude", port: routedWorkshop(workshops) };
}

function sourceControl(
  config: Config,
  github: ReadonlyMap<string, GitHubSourceControl> | undefined,
  repository: FakeRepository,
): Chosen<Ports["sourceControlOf"]> {
  if (!config.github || !github) {
    const fake = new FakeSourceControl(repository);
    return { adapter: "fake", port: () => fake };
  }
  const port = (repo: string) => {
    const client = github.get(repo);
    if (!client) throw new Error(`The server has no GitHub client for ${repo}`);
    return client;
  };
  if ("token" in config.github.auth) return { adapter: "github", port };
  // Minting the first installation tokens proves the app id, key and installation before start.
  return {
    adapter: "github-app",
    port,
    ready: async () => {
      await Promise.all([...github.values()].map((client) => client.token()));
    },
  };
}

function chat(config: Config, log: Logger): Chosen<ChatChannel[]> {
  if (!config.slack) return { adapter: "fake", port: [new FakeChatChannel({ name: "fake-chat" })] };
  const slack = new SlackChannel({
    config: config.slack,
    onPosted: ({ channel, ts, threadTs }) =>
      log(`slack: posted ${ts} in ${channel}${threadTs ? ` thread ${threadTs}` : ""}`),
  });
  return { adapter: "slack", port: [slack] };
}

function incidentLog(notion: NotionAdapters | undefined, log: Logger): Chosen<IncidentLog> {
  if (!notion) return { adapter: "fake", port: new FakeIncidentLog({ log }) };
  return { adapter: "notion", port: notion.incidentLog, ready: notion.ready };
}

/** Without Notion, the fake runbooks go with the fake agent, whose stories they belong to. A real
 * agent's incident gets no runbook: the fake ones would match its error by a word or two. */
function runbooks(notion: NotionAdapters | undefined, scripted: boolean): Chosen<Runbooks> {
  if (notion) return { adapter: "notion", port: notion.runbooks };
  if (scripted) return { adapter: "fake", port: new FakeRunbooks() };
  return { adapter: "none", port: { search: async () => [] } };
}

function metrics(sentry?: SentryApi): Chosen<Metrics> {
  if (!sentry) return { adapter: "fake", port: new FakeMetrics() };
  return { adapter: "sentry", port: new SentryMetrics(sentry) };
}

function alertSource(config: Config, log: Logger, sentry?: SentryApi): Chosen<AlertSource> {
  if (!sentry || !config.sentryPoll) {
    return { adapter: sentry ? "off" : "fake", port: new FakeAlertSource() };
  }
  const { intervalMs } = config.sentryPoll;
  // A poller for each project: they share the client, and so its token.
  const pollers = config.sentryProjects.map(
    (project) => new SentryIssuePoller({ api: sentry, project, intervalMs, log }),
  );
  return { adapter: "sentry-poll", port: alertSources(pollers) };
}

function transcriber(config: Config): Chosen<Transcriber> {
  if (!config.voice.deepgram) {
    return { adapter: "fake", port: new FakeTranscriber(config.voice.fakeTranscript) };
  }
  return { adapter: "deepgram", port: new DeepgramTranscriber(config.voice.deepgram) };
}

/** Builds every port and logs one line naming the adapter each one uses. */
export function buildPorts(config: Config, log: Logger): BuiltPorts {
  // One client, because each token it mints for the installation revokes the one before.
  const sentry = config.sentry && new SentryApi(config.sentry);
  // One GitHub client per repository for its merges and the workshop's pushes, so they share
  // installation tokens.
  const { github: githubConfig } = config;
  const github =
    githubConfig &&
    new Map(
      config.repositories.all.map((repo) => [
        repo,
        new GitHubSourceControl({
          repo,
          auth: githubConfig.auth,
          acceptMode: githubConfig.acceptMode,
        }),
      ]),
    );
  // The fake workshop and the fake source control share one fake repository, kept on disk.
  const repository = new FakeRepository(config.repositories.all[0], {
    file: fakeRepositoryFile(config.stateFile),
  });
  const notion = config.notion && notionAdapters(config.notion, log);
  const agent = workshop(config, log, github, repository);
  const chosen = {
    workshop: agent,
    sourceControl: sourceControl(config, github, repository),
    chat: chat(config, log),
    incidentLog: incidentLog(notion, log),
    runbooks: runbooks(notion, agent.adapter === "fake"),
    metrics: metrics(sentry),
    alertSource: alertSource(config, log, sentry),
    transcriber: transcriber(config),
  };
  const summary = Object.entries(chosen)
    .map(([name, { adapter }]) => `${name}=${adapter}`)
    .join(" ");
  log(`adapters: ${summary}`);
  if (config.repositories.all.length > 1) {
    log(`repositories: ${config.repositories.all.join(", ")}`);
  }
  const checks = Object.values(chosen).flatMap((choice) => (choice.ready ? [choice.ready] : []));
  return {
    ready: async () => {
      await Promise.all(checks.map((check) => check()));
    },
    workshop: chosen.workshop.port,
    sourceControlOf: chosen.sourceControl.port,
    chat: chosen.chat.port,
    incidentLog: chosen.incidentLog.port,
    runbooks: chosen.runbooks.port,
    metrics: chosen.metrics.port,
    transcriber: chosen.transcriber.port,
    alertSource: chosen.alertSource.port,
  };
}
