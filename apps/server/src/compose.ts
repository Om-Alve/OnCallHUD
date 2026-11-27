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
  FakeRepository,
  FakeRunbooks,
  FakeSourceControl,
  FakeTranscriber,
  FakeWorkshop,
} from "./fakes";
import * as fixerFolder from "./fixer";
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
import type { Workshop } from "./workshop";

// The workshop branch exports createWorkshop(config, deps) from ./fixer. Until it merges this is
// the one line that does not compile on its own; delete the directive when it does.
// @ts-expect-error createWorkshop does not exist before the workshop branch merges.
const { createWorkshop } = fixerFolder;
import { SentryApi, SentryMetrics } from "./sentry-api";
import { SlackChannel } from "./slack";

interface Chosen<T> {
  adapter: string;
  port: T;
  /** A check that the adapter can work, awaited before the server starts. */
  ready?: () => Promise<void>;
}

export interface BuiltPorts extends Ports {
  /** Rejects with the first adapter's reason when one cannot work. */
  ready(): Promise<void>;
  /** Legacy: read only by the old fixer folder's tests; goes when the workshop branch merges. */
  fixer: Fixer;
}

// Legacy: only the old fixer folder's tests read `fixer`; nothing runs it. It goes when the
// workshop branch merges.
function fixer(config: Config, log: Logger, runbooks: Runbooks): Chosen<Fixer> {
  if (!config.anthropic || !config.github) {
    return { adapter: "fake", port: new FakeFixer({ stepMs: config.fakeAgentStepMs }) };
  }
  return {
    adapter: "claude",
    port: fixerFolder.createClaudeFixer(config.anthropic, config.github, runbooks, log),
  };
}

function workshop(
  config: Config,
  log: Logger,
  runbooks: Runbooks,
  repository: FakeRepository,
): Chosen<Workshop> {
  if (!config.anthropic || !config.github || createWorkshop === undefined) {
    return {
      adapter: "fake",
      port: new FakeWorkshop({ repository, stepMs: config.fakeAgentStepMs }),
    };
  }
  return { adapter: "claude", port: createWorkshop(config, { runbooks, log }) };
}

function sourceControl(
  config: Config,
  _log: Logger,
  repository: FakeRepository,
): Chosen<SourceControl> {
  if (!config.github) return { adapter: "fake", port: new FakeSourceControl(repository) };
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

function metrics(config: Config, _log: Logger): Chosen<Metrics> {
  if (!config.sentry) return { adapter: "fake", port: new FakeMetrics() };
  return { adapter: "sentry", port: new SentryMetrics(new SentryApi(config.sentry)) };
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
  // The fake workshop and the fake source control share one fake main branch.
  const repository = new FakeRepository(config.repository);
  const chosen = {
    fixer: fixer(config, log, chosenRunbooks.port),
    sourceControl: sourceControl(config, log, repository),
    chat: chat(config, log),
    incidentLog: incidentLog(config, log),
    runbooks: chosenRunbooks,
    metrics: metrics(config, log),
    transcriber: transcriber(config, log),
    workshop: workshop(config, log, chosenRunbooks.port, repository),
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
    workshop: chosen.workshop.port,
    sourceControl: chosen.sourceControl.port,
    chat: chosen.chat.port,
    incidentLog: chosen.incidentLog.port,
    runbooks: chosen.runbooks.port,
    metrics: chosen.metrics.port,
    transcriber: chosen.transcriber.port,
  };
}
