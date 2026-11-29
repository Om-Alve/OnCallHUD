import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { GitHubSourceControl } from "./github";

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

describe("SERVER_URL", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it("keeps the origin of the address a phone reaches the server at", () => {
    expect(
      loadConfig({ ...base, SERVER_URL: " https://hud.example.ts.net:8787/oncall " }).serverUrl,
    ).toBe("https://hud.example.ts.net:8787");
    expect(loadConfig({ ...base, SERVER_URL: " " }).serverUrl).toBeUndefined();
    expect(loadConfig(base).serverUrl).toBeUndefined();
  });

  it.each(["hud.example.ts.net:8787", "ftp://hud.example.ts.net"])("refuses %s", (value) => {
    expect(() => loadConfig({ ...base, SERVER_URL: value })).toThrow(
      "SERVER_URL must be the address a phone reaches this server at, such as https://my-server.my-tailnet.ts.net:8787.",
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
});

describe("more than one repository", () => {
  const base = {
    SENTRY_WEBHOOK_SECRET: "x",
    OWNER_SECRET: "0123456789abcdef0123456789abcdef",
    GITHUB_TOKEN: "ghp_test",
  };
  const GITHUB_REPO = "acme/checkout-api, acme/orders-api, billing = acme/billing-service";
  const ALL = ["acme/checkout-api", "acme/orders-api", "acme/billing-service"];

  it("sends each project GITHUB_REPO names to its repository, and any other to the first", () => {
    const { repositories } = loadConfig({ ...base, GITHUB_REPO });
    expect(repositories.all).toEqual(ALL);
    expect(
      ["checkout-api", "orders-api", "billing", "unknown"].map((s) => repositories.of(s)),
    ).toEqual([
      "acme/checkout-api",
      "acme/orders-api",
      "acme/billing-service",
      "acme/checkout-api",
    ]);
  });

  it("polls SENTRY_PROJECT and every project GITHUB_REPO names, and counts them on standby", () => {
    const config = loadConfig({
      ...base,
      GITHUB_REPO,
      SENTRY_AUTH_TOKEN: "t",
      SENTRY_ORG: "acme",
      SENTRY_PROJECT: "checkout-api",
    });
    expect(config.sentryProjects).toEqual(["checkout-api", "orders-api", "billing"]);
    expect(config.services).toEqual(["checkout-api", "orders-api", "billing"]);
  });

  it("is one repository when GITHUB_REPO names one, whatever the service", () => {
    const { repositories } = loadConfig({ ...base, GITHUB_REPO: "acme/checkout-api" });
    expect(repositories.all).toEqual(["acme/checkout-api"]);
    expect(repositories.of("orders-api")).toBe("acme/checkout-api");
  });

  it.each([
    [
      "checkout-api",
      'GITHUB_REPO must look like owner/name, or project=owner/name after the first, got "checkout-api".',
    ],
    ["acme/a,orders=orders", 'got "orders=orders".'],
    ["acme/a,x=acme/b,x=acme/c", "GITHUB_REPO names the project x twice."],
  ])("refuses GITHUB_REPO=%s", (value, message) => {
    expect(() => loadConfig({ ...base, GITHUB_REPO: value })).toThrow(message);
  });

  it("gives each repository its own GitHub client, and refuses one it does not have", () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-compose-"));
    try {
      const config = loadConfig({ ...base, GITHUB_REPO, STATE_FILE: join(dir, "state.json") });
      const ports = buildPorts(config, () => {});
      expect(
        config.repositories.all.map((repository) => {
          const client = ports.sourceControlOf(repository);
          return client instanceof GitHubSourceControl ? client.repo : undefined;
        }),
      ).toEqual(ALL);
      expect(() => ports.sourceControlOf("acme/other")).toThrow(
        "The server has no GitHub client for acme/other",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runbooks without Notion", () => {
  const dir = mkdtempSync(join(tmpdir(), "oncall-compose-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const base = {
    SENTRY_WEBHOOK_SECRET: "x",
    OWNER_SECRET: "0123456789abcdef0123456789abcdef",
    STATE_FILE: join(dir, "state.json"),
  };
  const CRASH = "TypeError: Cannot read properties of undefined (reading 'price') checkout";
  const build = (env: Record<string, string>) => {
    const lines: string[] = [];
    const ports = buildPorts(loadConfig({ ...base, ...env }), (line) => lines.push(line));
    return { ports, adapters: lines.find((line) => line.startsWith("adapters:")) ?? "" };
  };

  it("are the fake agent's own in fake mode", async () => {
    const { ports, adapters } = build({});
    expect(adapters).toContain("workshop=fake");
    expect(adapters).toContain("runbooks=fake");
    expect(await ports.runbooks.search(CRASH)).toHaveLength(1);
  });

  it("are none for a real agent, whatever its error mentions", async () => {
    const { ports, adapters } = build({
      GITHUB_REPO: "acme/shop",
      GITHUB_TOKEN: "ghp_test",
      ANTHROPIC_API_KEY: "sk-test",
      ANTHROPIC_MODEL: "claude-test",
    });
    expect(adapters).toContain("workshop=claude");
    expect(adapters).toContain("runbooks=none");
    expect(await ports.runbooks.search(CRASH)).toEqual([]);
  });
});
