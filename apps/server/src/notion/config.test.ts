import { describe, expect, it } from "vitest";
import { buildPorts } from "../compose";
import { loadConfig } from "../config";

describe("the notion config group", () => {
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
});
