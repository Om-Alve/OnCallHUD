// The only place that picks fake or real adapters. A port is real only when its whole
// credential group is present; a partial group is a startup error naming the missing variable.
// One function per port, so each adapter phase edits only its own function and config group.
import type { Config } from "./config";
import { DeepgramTranscriber } from "./deepgram";
import {
  FakeChatChannel,
  FakeFixer,
  FakeIncidentLog,
  FakeMetrics,
  FakeRunbooks,
  FakeSourceControl,
  FakeTranscriber,
} from "./fakes";
import { createClaudeFixer } from "./fixer";
import { GitHubSourceControl } from "./github";
import type { Logger } from "./incident-service";
import { notionAdapters } from "./notion";
import type {
  ChatChannel,
  Fixer,
  IncidentLog,
  Metrics,
  Ports,
  Runbooks,
  SourceControl,
  Transcriber,
} from "./ports";
import { SentryApi, SentryMetrics } from "./sentry-api";
import { type AlertSource, FakeAlertSource, SentryIssuePoller } from "./sentry-poller";
import { SlackChannel } from "./slack";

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

function fixer(config: Config, log: Logger, runbooks: Runbooks): Chosen<Fixer> {
  if (!config.anthropic || !config.github) {
    return { adapter: "fake", port: new FakeFixer({ stepMs: config.fakeAgentStepMs }) };
  }
  return {
    adapter: "claude",
    port: createClaudeFixer(config.anthropic, config.github, runbooks, log),
  };
}

function sourceControl(config: Config, _log: Logger): Chosen<SourceControl> {
  if (!config.github) return { adapter: "fake", port: new FakeSourceControl() };
  const github = new GitHubSourceControl(config.github);
  if ("token" in config.github.auth) return { adapter: "github", port: github };
  // Minting the first installation token proves the app id, key and installation before start.
  return { adapter: "github-app", port: github, ready: async () => void (await github.token()) };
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

function incidentLog(config: Config, log: Logger): Chosen<IncidentLog> {
  if (!config.notion) return { adapter: "fake", port: new FakeIncidentLog({ log }) };
  const notion = notionAdapters(config.notion, log);
  return { adapter: "notion", port: notion.incidentLog, ready: notion.ready };
}

function runbooks(config: Config, log: Logger): Chosen<Runbooks> {
  if (!config.notion) return { adapter: "fake", port: new FakeRunbooks() };
  return { adapter: "notion", port: notionAdapters(config.notion, log).runbooks };
}

function metrics(config: Config, _log: Logger, sentry?: SentryApi): Chosen<Metrics> {
  if (!sentry) return { adapter: "fake", port: new FakeMetrics() };
  return { adapter: "sentry", port: new SentryMetrics(sentry) };
}

function alertSource(config: Config, log: Logger, sentry?: SentryApi): Chosen<AlertSource> {
  if (!sentry || !config.sentryPoll) {
    return { adapter: sentry ? "off" : "fake", port: new FakeAlertSource() };
  }
  const { intervalMs } = config.sentryPoll;
  return { adapter: "sentry-poll", port: new SentryIssuePoller({ api: sentry, intervalMs, log }) };
}

function transcriber(config: Config, _log: Logger): Chosen<Transcriber> {
  if (!config.voice.deepgram) {
    return { adapter: "fake", port: new FakeTranscriber(config.voice.fakeTranscript) };
  }
  return { adapter: "deepgram", port: new DeepgramTranscriber(config.voice.deepgram) };
}

/** Builds every port and logs one line naming the adapter each one uses. */
export function buildPorts(config: Config, log: Logger): BuiltPorts {
  const chosenRunbooks = runbooks(config, log);
  // One client, because each token it mints for the installation revokes the one before.
  const sentry = config.sentry && new SentryApi(config.sentry);
  const chosen = {
    fixer: fixer(config, log, chosenRunbooks.port),
    sourceControl: sourceControl(config, log),
    chat: chat(config, log),
    incidentLog: incidentLog(config, log),
    runbooks: chosenRunbooks,
    metrics: metrics(config, log, sentry),
    alertSource: alertSource(config, log, sentry),
    transcriber: transcriber(config, log),
  };
  const summary = Object.entries(chosen)
    .map(([name, { adapter }]) => `${name}=${adapter}`)
    .join(" ");
  log(`adapters: ${summary}`);
  const checks = Object.values(chosen).flatMap((choice) => (choice.ready ? [choice.ready] : []));
  return {
    ready: async () => {
      await Promise.all(checks.map((check) => check()));
    },
    fixer: chosen.fixer.port,
    sourceControl: chosen.sourceControl.port,
    chat: chosen.chat.port,
    incidentLog: chosen.incidentLog.port,
    runbooks: chosen.runbooks.port,
    metrics: chosen.metrics.port,
    transcriber: chosen.transcriber.port,
    alertSource: chosen.alertSource.port,
  };
}
