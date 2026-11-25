import { describe, expect, it } from "vitest";
import { buildPorts } from "../compose";
import { loadConfig } from "../config";
import { NotionIncidentLog } from "./incident-log";
import { NotionRunbooks } from "./runbooks";

describe("the notion config group", () => {
  it("is absent when neither variable is set", () => {
    expect(loadConfig({ SENTRY_WEBHOOK_SECRET: "x", NOTION_TOKEN: "" }).notion).toBeUndefined();
  });

  it.each([
    [{ NOTION_TOKEN: "secret" }, "NOTION_PARENT_PAGE_ID is required when NOTION_TOKEN is set."],
    [
      { NOTION_PARENT_PAGE_ID: "page" },
      "NOTION_TOKEN is required when NOTION_PARENT_PAGE_ID is set.",
    ],
  ])("names the missing variable for %j", (env, message) => {
    expect(() => loadConfig({ SENTRY_WEBHOOK_SECRET: "x", ...env })).toThrow(message);
  });

  it("picks the notion adapters when the group is complete", () => {
    const logged: string[] = [];
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      NOTION_TOKEN: "secret",
      NOTION_PARENT_PAGE_ID: "page",
    });
    // The startup lookup is not awaited; a failing fetch keeps the test off the network.
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      Response.json({ code: "unauthorized", message: "no" }, { status: 401 });
    try {
      const ports = buildPorts(config, (message) => logged.push(message));
      expect(ports.incidentLog).toBeInstanceOf(NotionIncidentLog);
      expect(ports.runbooks).toBeInstanceOf(NotionRunbooks);
      expect(logged[0]).toBe(
        "adapters: fixer=fake sourceControl=fake chat=fake incidentLog=notion runbooks=notion metrics=fake transcriber=fake",
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
