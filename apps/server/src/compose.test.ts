import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

describe("Sentry config", () => {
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

describe("the voice group", () => {
  it("refuses DEEPGRAM_MODEL without a key", () => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        DEEPGRAM_MODEL: "nova-3",
      }),
    ).toThrow("DEEPGRAM_API_KEY is required when DEEPGRAM_MODEL is set.");
  });
});

describe("the board's limits", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it.each([
    [{ MAX_AGENTS: "0" }, "MAX_AGENTS must be at least 1."],
    [
      { WATCH_MS: "60000", WATCH_GRACE_MS: "60000" },
      "WATCH_GRACE_MS (60000) must be less than WATCH_MS (60000).",
    ],
  ])("refuses %o", (env, message) => {
    expect(() => loadConfig({ ...base, ...env })).toThrow(message);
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
});
