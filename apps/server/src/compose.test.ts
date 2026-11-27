import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { DeepgramTranscriber } from "./deepgram";
import {
  FakeChatChannel,
  FakeIncidentLog,
  FakeMetrics,
  FakeRunbooks,
  FakeSourceControl,
  FakeTranscriber,
  FakeWorkshop,
  tweakedFixLine,
} from "./fakes";
import { ClaudeWorkshop } from "./fixer/claude-workshop";
import { GitHubSourceControl } from "./github";
import { SentryMetrics } from "./sentry-api";
import { FakeAlertSource, SentryIssuePoller } from "./sentry-poller";

describe("buildPorts", () => {
  it("uses every fake and says so in one line when no credentials are set", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" }),
      (message) => logged.push(message),
    );
    expect(ports.workshop).toBeInstanceOf(FakeWorkshop);
    expect(ports.sourceControl).toBeInstanceOf(FakeSourceControl);
    expect(ports.chat).toHaveLength(1);
    expect(ports.chat[0]).toBeInstanceOf(FakeChatChannel);
    expect(ports.incidentLog).toBeInstanceOf(FakeIncidentLog);
    expect(ports.runbooks).toBeInstanceOf(FakeRunbooks);
    expect(ports.metrics).toBeInstanceOf(FakeMetrics);
    expect(logged).toEqual([
      "adapters: workshop=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake alertSource=fake transcriber=fake",
    ]);
  });
});

describe("Sentry config", () => {
  it("uses Sentry metrics when the whole group is set", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        SENTRY_AUTH_TOKEN: "t",
        SENTRY_ORG: "none-w04",
        SENTRY_PROJECT: "checkout-api",
      }),
      (message) => logged.push(message),
    );
    expect(ports.metrics).toBeInstanceOf(SentryMetrics);
    expect(logged[0]).toContain(" metrics=sentry");
  });

  it("mints tokens from the installation when no static token is set", () => {
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "client-secret",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      SENTRY_CLIENT_ID: "client-1",
      SENTRY_INSTALLATION_ID: "inst-1",
      SENTRY_ORG: "none-w04",
      SENTRY_PROJECT: "checkout-api",
    });
    expect(config.sentry).toEqual({
      auth: { clientId: "client-1", clientSecret: "client-secret", installationId: "inst-1" },
      org: "none-w04",
      project: "checkout-api",
    });
  });

  it("refuses a partial group and names the missing variable", () => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        SENTRY_ORG: "none-w04",
        SENTRY_PROJECT: "p",
      }),
    ).toThrow(
      "SENTRY_CLIENT_ID and SENTRY_INSTALLATION_ID are required when SENTRY_ORG and SENTRY_PROJECT are set.",
    );
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        SENTRY_AUTH_TOKEN: "t",
        SENTRY_ORG: "none-w04",
      }),
    ).toThrow("SENTRY_PROJECT is required when SENTRY_AUTH_TOKEN and SENTRY_ORG are set.");
  });
});

describe("polling Sentry", () => {
  const SENTRY = {
    SENTRY_WEBHOOK_SECRET: "x",
    OWNER_SECRET: "0123456789abcdef0123456789abcdef",
    SENTRY_AUTH_TOKEN: "t",
    SENTRY_ORG: "none-w04",
    SENTRY_PROJECT: "checkout-api",
  };

  it("is on, once a second, when the Sentry group is set", () => {
    const logged: string[] = [];
    const config = loadConfig(SENTRY);
    expect(config.sentryPoll).toEqual({ intervalMs: 1000 });
    const ports = buildPorts(config, (message) => logged.push(message));
    expect(ports.alertSource).toBeInstanceOf(SentryIssuePoller);
    expect(logged[0]).toContain(" alertSource=sentry-poll ");
  });

  it("takes its interval from SENTRY_POLL_INTERVAL_MS and refuses one under 500 ms", () => {
    expect(loadConfig({ ...SENTRY, SENTRY_POLL_INTERVAL_MS: "2000" }).sentryPoll).toEqual({
      intervalMs: 2000,
    });
    expect(() => loadConfig({ ...SENTRY, SENTRY_POLL_INTERVAL_MS: "200" })).toThrow(
      "SENTRY_POLL_INTERVAL_MS must be at least 500.",
    );
  });

  it("is off with SENTRY_POLL=off, leaving the webhook alone to open incidents", () => {
    const logged: string[] = [];
    const config = loadConfig({ ...SENTRY, SENTRY_POLL: "off" });
    expect(config.sentryPoll).toBeUndefined();
    const ports = buildPorts(config, (message) => logged.push(message));
    expect(ports.alertSource).toBeInstanceOf(FakeAlertSource);
    expect(logged[0]).toContain(" metrics=sentry alertSource=off ");
  });

  it("stays off without the Sentry group, whatever the poll variables say", () => {
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      SENTRY_POLL: "on",
      SENTRY_POLL_INTERVAL_MS: "1000",
    });
    expect(config.sentryPoll).toBeUndefined();
  });

  it("refuses a SENTRY_POLL other than on or off", () => {
    expect(() => loadConfig({ ...SENTRY, SENTRY_POLL: "yes" })).toThrow("SENTRY_POLL");
  });
});

describe("FakeRunbooks", () => {
  it.each(["TypeError: reading 'price'", "NULL CART", "cart.items is undefined"])(
    "returns the Null Cart Guard runbook for %s",
    async (query) => {
      expect(await new FakeRunbooks().search(query)).toEqual([
        {
          title: "Null Cart Guard",
          notionPageId: "fake-runbook-4",
          steps: [
            "Confirm errors started with the last deploy",
            "Guard empty cart and return 400",
            "Watch the error rate return to baseline",
          ],
        },
      ]);
    },
  );

  it("returns nothing for an unrelated query", async () => {
    expect(await new FakeRunbooks().search("Redis connection refused")).toEqual([]);
  });
});

describe("the voice group", () => {
  it("picks Deepgram when DEEPGRAM_API_KEY is set and names it in the adapters line", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        DEEPGRAM_API_KEY: "dg",
      }),
      (message) => logged.push(message),
    );
    expect(ports.transcriber).toBeInstanceOf(DeepgramTranscriber);
    expect(logged[0]?.endsWith(" transcriber=deepgram")).toBe(true);
  });

  it("refuses DEEPGRAM_MODEL without a key", () => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        DEEPGRAM_MODEL: "nova-3",
      }),
    ).toThrow("DEEPGRAM_API_KEY is required when DEEPGRAM_MODEL is set.");
  });

  it("hears FAKE_TRANSCRIPT, the default sentence, or fails when it is empty", async () => {
    const pcm = new Uint8Array(4);
    const fake = (env: Record<string, string>) =>
      buildPorts(
        loadConfig({
          SENTRY_WEBHOOK_SECRET: "x",
          OWNER_SECRET: "0123456789abcdef0123456789abcdef",
          ...env,
        }),
        () => {},
      ).transcriber;
    expect(fake({})).toBeInstanceOf(FakeTranscriber);
    expect(await fake({}).transcribe(pcm, 16000)).toBe("Also log a warning before returning 400");
    expect(await fake({ FAKE_TRANSCRIPT: "Return 422 instead" }).transcribe(pcm, 16000)).toBe(
      "Return 422 instead",
    );
    await expect(fake({ FAKE_TRANSCRIPT: "" }).transcribe(pcm, 16000)).rejects.toThrow(
      "FAKE_TRANSCRIPT is empty",
    );
  });
});

describe("the workshop", () => {
  const github = { GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t" };
  const anthropic = { ANTHROPIC_API_KEY: "k", ANTHROPIC_MODEL: "claude-opus-5-5" };
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it("is Claude's when the anthropic and github groups are set", () => {
    const logged: string[] = [];
    const ports = buildPorts(loadConfig({ ...base, ...github, ...anthropic }), (message) =>
      logged.push(message),
    );
    expect(ports.workshop).toBeInstanceOf(ClaudeWorkshop);
    expect(ports.sourceControl).toBeInstanceOf(GitHubSourceControl);
    expect(logged[0]).toContain("workshop=claude sourceControl=github");
  });

  it("stays fake without GitHub, since the agent needs somewhere to open the PR", () => {
    const ports = buildPorts(loadConfig({ ...base, ...anthropic }), () => {});
    expect(ports.workshop).toBeInstanceOf(FakeWorkshop);
  });

  it("refuses to start with half the anthropic group, naming the missing variable", () => {
    expect(() => loadConfig({ ...base, ANTHROPIC_MODEL: "claude-opus-5-5" })).toThrow(
      "ANTHROPIC_API_KEY is required when ANTHROPIC_MODEL is set.",
    );
  });
});

describe("the board's limits", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it("defaults to two agents and a five-minute watch whose first minute does not count", () => {
    expect(loadConfig(base)).toMatchObject({
      maxAgents: 2,
      watch: { ms: 300_000, graceMs: 60_000 },
    });
    expect(
      loadConfig({ ...base, MAX_AGENTS: "3", WATCH_MS: "120000", WATCH_GRACE_MS: "0" }),
    ).toMatchObject({ maxAgents: 3, watch: { ms: 120_000, graceMs: 0 } });
  });

  it.each([
    [{ MAX_AGENTS: "0" }, "MAX_AGENTS must be at least 1."],
    [{ MAX_AGENTS: "1.5" }, "MAX_AGENTS must be a whole number."],
    [{ WATCH_MS: "0" }, "WATCH_MS must be more than 0."],
    [{ WATCH_GRACE_MS: "-1" }, "WATCH_GRACE_MS must not be negative."],
    [
      { WATCH_MS: "60000", WATCH_GRACE_MS: "60000" },
      "WATCH_GRACE_MS (60000) must be less than WATCH_MS (60000).",
    ],
  ])("refuses %o", (env, message) => {
    expect(() => loadConfig({ ...base, ...env })).toThrow(message);
  });
});

describe("the fake workshop's timing", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it("re-tests as fast as an agent step unless FAKE_RETEST_MS says otherwise", () => {
    expect(loadConfig({ ...base, FAKE_AGENT_STEP_MS: "200" })).toMatchObject({
      fakeAgentStepMs: 200,
      fakeRetestMs: 200,
    });
    expect(
      loadConfig({ ...base, FAKE_AGENT_STEP_MS: "200", FAKE_RETEST_MS: "9000" }),
    ).toMatchObject({ fakeAgentStepMs: 200, fakeRetestMs: 9000 });
    expect(loadConfig({ ...base, FAKE_RETEST_MS: "" })).toMatchObject({ fakeRetestMs: 1500 });
  });
});

describe("FakeWorkshop revisions", () => {
  it("derive the fix line from the instruction within 42 characters", () => {
    expect(tweakedFixLine("Also log a warning before returning 400.")).toBe(
      "Log a warning before returning 400",
    );
    expect(tweakedFixLine("please return 422 with a clear message for an empty cart")).toBe(
      "Return 422 with a clear message for an em…",
    );
  });
});

describe("credential groups", () => {
  it("treats blank and whitespace values as unset in every group", () => {
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      ANTHROPIC_API_KEY: " ",
      ANTHROPIC_MODEL: "",
      GITHUB_REPO: "",
      GITHUB_TOKEN: " ",
      SENTRY_ORG: "",
      NOTION_TOKEN: " ",
      SLACK_BOT_TOKEN: "",
      DEEPGRAM_MODEL: " ",
    });
    expect([config.anthropic, config.github, config.sentry, config.notion, config.slack]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(config.voice.deepgram).toBeUndefined();
  });

  it("lists three missing variables with commas", () => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        SENTRY_CLIENT_ID: "c",
      }),
    ).toThrow(
      "SENTRY_INSTALLATION_ID, SENTRY_ORG and SENTRY_PROJECT are required when SENTRY_CLIENT_ID is set.",
    );
  });
});
