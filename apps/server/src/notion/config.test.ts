import { describe, expect, it } from "vitest";
import { buildPorts } from "../compose";
import { loadConfig } from "../config";
import { NotionIncidentLog } from "./incident-log";
import { NotionRunbooks } from "./runbooks";

describe("the notion config group", () => {
  it("is absent when neither variable is set", () => {
    expect(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        NOTION_TOKEN: "",
      }).notion,
    ).toBeUndefined();
  });

  it.each([
    [{ NOTION_TOKEN: "secret" }, "NOTION_PARENT_PAGE_ID is required when NOTION_TOKEN is set."],
    [
      { NOTION_PARENT_PAGE_ID: "page" },
      "NOTION_TOKEN is required when NOTION_PARENT_PAGE_ID is set.",
    ],
  ])("names the missing variable for %j", (env, message) => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        ...env,
      }),
    ).toThrow(message);
  });

  it("picks the notion adapters when the group is complete", () => {
    const logged: string[] = [];
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      NOTION_TOKEN: "secret",
      NOTION_PARENT_PAGE_ID: "page",
    });
    // Nothing is fetched until ready() is called; the stub keeps a stray call off the network.
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      Response.json({ code: "unauthorized", message: "no" }, { status: 401 });
    try {
      const ports = buildPorts(config, (message) => logged.push(message));
      expect(ports.incidentLog).toBeInstanceOf(NotionIncidentLog);
      expect(ports.runbooks).toBeInstanceOf(NotionRunbooks);
      expect(logged[0]).toBe(
        "adapters: workshop=fake sourceControl=fake chat=fake incidentLog=notion runbooks=notion metrics=fake alertSource=fake transcriber=fake",
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("fails the readiness check with the notion:setup hint when a database is missing", async () => {
    const config = loadConfig({
      SENTRY_WEBHOOK_SECRET: "x",
      OWNER_SECRET: "0123456789abcdef0123456789abcdef",
      NOTION_TOKEN: "secret",
      NOTION_PARENT_PAGE_ID: "page",
    });
    const realFetch = globalThis.fetch;
    const requested: string[] = [];
    globalThis.fetch = async (input) => {
      requested.push(String(input));
      return Response.json({ object: "list", results: [], has_more: false, next_cursor: null });
    };
    try {
      const ports = buildPorts(config, () => {});
      expect(requested).toEqual([]);
      await expect(ports.ready()).rejects.toThrow(
        'Notion database "Runbooks" and "Incident Log" not found under the parent page. Run `pnpm --filter @oncall-hud/server notion:setup`.',
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("passes the readiness check with only fake adapters", async () => {
    await expect(
      buildPorts(
        loadConfig({
          SENTRY_WEBHOOK_SECRET: "x",
          OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        }),
        () => {},
      ).ready(),
    ).resolves.toBeUndefined();
  });
});
