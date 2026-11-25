import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import {
  FakeChatChannel,
  FakeFixer,
  FakeIncidentLog,
  FakeMetrics,
  FakeRunbooks,
  FakeSourceControl,
} from "./fakes";
import { SentryMetrics } from "./sentry-api";

describe("buildPorts", () => {
  it("uses every fake and says so in one line when no credentials are set", () => {
    const logged: string[] = [];
    const ports = buildPorts(loadConfig({ SENTRY_WEBHOOK_SECRET: "x" }), (message) =>
      logged.push(message),
    );
    expect(ports.fixer).toBeInstanceOf(FakeFixer);
    expect(ports.sourceControl).toBeInstanceOf(FakeSourceControl);
    expect(ports.chat).toHaveLength(1);
    expect(ports.chat[0]).toBeInstanceOf(FakeChatChannel);
    expect(ports.incidentLog).toBeInstanceOf(FakeIncidentLog);
    expect(ports.runbooks).toBeInstanceOf(FakeRunbooks);
    expect(ports.metrics).toBeInstanceOf(FakeMetrics);
    expect(logged).toEqual([
      "adapters: fixer=fake sourceControl=fake chat=fake incidentLog=fake runbooks=fake metrics=fake",
    ]);
  });
});

describe("Sentry config", () => {
  it("uses Sentry metrics when the whole group is set", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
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
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", SENTRY_ORG: "none-w04", SENTRY_PROJECT: "p" }),
    ).toThrow(
      "Invalid server config: SENTRY_CLIENT_ID, SENTRY_INSTALLATION_ID must be set together with SENTRY_ORG, SENTRY_PROJECT.",
    );
    expect(() =>
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", SENTRY_AUTH_TOKEN: "t", SENTRY_ORG: "none-w04" }),
    ).toThrow(
      "Invalid server config: SENTRY_PROJECT must be set together with SENTRY_AUTH_TOKEN, SENTRY_ORG.",
    );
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
