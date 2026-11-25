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
