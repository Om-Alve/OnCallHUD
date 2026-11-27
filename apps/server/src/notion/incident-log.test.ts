import type { Incident, IncidentIn } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { FAKE_ROOT_CAUSE } from "../fakes";
import { sampleQueued, sampleResolved } from "../samples";
import { loadFixtureAlert } from "../sentry";
import { NotionClient } from "./client";
import { NotionIncidentLog } from "./incident-log";

const OPENED_AT = Date.UTC(2026, 10, 28, 19, 14, 3);
const alert = {
  ...loadFixtureAlert(),
  issueUrl: "https://sentry.io/organizations/acme/issues/6012345678/",
};
const TRIAGING: Incident = sampleQueued(alert, OPENED_AT);

const RESOLVED: IncidentIn<"resolved"> = sampleResolved(alert, {
  openedAt: OPENED_AT,
  mergedAt: OPENED_AT + 40_000,
  resolvedAt: OPENED_AT + 102_000,
});
const DETAILS = { mttrMs: 102_000, watchMs: 60_000, rootCause: FAKE_ROOT_CAUSE };

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function page(id: string): Response {
  return Response.json({ id, url: `https://app.notion.com/p/${id}`, properties: {} });
}

/** A Notion API stand-in: page creations answer from the queue, everything else succeeds. */
function scriptedNotion(creations: Promise<Response>[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const path = url.replace("https://api.notion.com/v1", "");
    const body = JSON.parse(String(init.body ?? "{}"));
    calls.push({ method: String(init.method), path, body });
    if (init.method === "POST" && path === "/pages") {
      const next = creations.shift();
      if (!next) throw new Error("unexpected page creation");
      return next;
    }
    if (init.method === "PATCH" && path.startsWith("/pages/"))
      return page(path.split("/")[2] ?? "");
    return Response.json({ object: "list", results: [] });
  };
  const log = new NotionIncidentLog({
    client: new NotionClient({ token: "t", fetch }),
    databases: async () => ({
      runbooks: { databaseId: "db-rb", dataSourceId: "ds-runbooks", url: "" },
      incidentLog: { databaseId: "db-il", dataSourceId: "ds-log", url: "" },
    }),
  });
  const route = () => calls.map((call) => `${call.method} ${call.path}`);
  return { log, calls, route };
}

describe("NotionIncidentLog", () => {
  it("makes a post-mortem written before the row exists wait for it and update the same page", async () => {
    const creation = deferred<Response>();
    const { log, calls, route } = scriptedNotion([creation.promise]);
    const created = log.createIncident(TRIAGING);
    const written = log.writePostMortem(RESOLVED, DETAILS);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(route()).toEqual(["POST /pages"]);

    creation.resolve(page("page-1"));
    expect(await created).toEqual({ pageId: "page-1" });
    await written;
    expect(route()).toEqual([
      "POST /pages",
      "PATCH /pages/page-1",
      "PATCH /blocks/page-1/children",
    ]);
    expect(calls[1]?.body.properties).toEqual({
      Status: { status: { name: "Resolved" } },
      Resolved: { date: { start: "2026-11-28T19:15:45.000Z" } },
      MTTR: { rich_text: [{ type: "text", text: { content: "1 min 42 s" } }] },
      "Pull request": { url: "https://github.com/acme/checkout-api/pull/412" },
      "Root cause": {
        rich_text: [{ type: "text", text: { content: "Null cart.items in v2.14.3" } }],
      },
    });
  });

  it("creates the row once when the first creation failed and a post-mortem follows", async () => {
    const rejected = Response.json(
      { object: "error", code: "validation_error", message: "bad property" },
      { status: 400 },
    );
    const { log, route } = scriptedNotion([
      Promise.resolve(rejected),
      Promise.resolve(page("page-2")),
    ]);
    await expect(log.createIncident(TRIAGING)).rejects.toThrow(
      "Notion 400 validation_error: bad property",
    );
    await Promise.all([
      log.writePostMortem(RESOLVED, DETAILS),
      log.writePostMortem(RESOLVED, DETAILS),
    ]);
    expect(route().filter((call) => call === "POST /pages")).toHaveLength(2);
    expect(route().slice(2)).toEqual([
      "PATCH /pages/page-2",
      "PATCH /pages/page-2",
      "PATCH /blocks/page-2/children",
      "PATCH /blocks/page-2/children",
    ]);
  });
});
