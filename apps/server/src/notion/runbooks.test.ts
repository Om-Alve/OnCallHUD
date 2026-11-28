import { describe, expect, it } from "vitest";
import { NotionClient } from "./client";
import { NotionRunbooks, type Runbook, rankRunbooks } from "./runbooks";
import { RUNBOOK_SEEDS } from "./seed-runbooks";

const RUNBOOKS: Runbook[] = RUNBOOK_SEEDS.map((seed, index) => ({
  title: seed.title,
  notionPageId: `runbook-${index + 1}`,
  service: seed.service,
  signatures: seed.signatures,
  steps: seed.steps,
}));

const titles = (query: string) => rankRunbooks(RUNBOOKS, query).map((runbook) => runbook.title);

describe("rankRunbooks", () => {
  it("matches the checkout TypeError to the checkout crash runbook alone", () => {
    expect(
      titles(
        "TypeError: Cannot read properties of undefined (reading 'price') firstItemPromotion src/checkout.ts",
      ),
    ).toEqual(["Checkout Crash Triage"]);
  });

  it.each(["the quick brown fox", "error", "checkout-api"])("returns nothing for %j", (query) => {
    expect(titles(query)).toEqual([]);
  });
});

describe("NotionRunbooks", () => {
  it("reads a runbook's steps and what its page says about the service", async () => {
    const rich = (text: string) => ({ rich_text: [{ plain_text: text }] });
    const list = (results: unknown[]) =>
      Response.json({ results, has_more: false, next_cursor: null });
    const client = new NotionClient({
      token: "t",
      fetch: async (url) =>
        String(url).endsWith("/data_sources/runbooks/query")
          ? list([
              {
                id: "page-1",
                url: "https://app.notion.com/p/page-1",
                properties: {
                  Runbook: { type: "title", title: [{ plain_text: "Checkout Crash Triage" }] },
                  Service: { type: "select", select: { name: "checkout-api" } },
                  Signatures: { type: "multi_select", multi_select: [{ name: "TypeError" }] },
                },
              },
            ])
          : list([
              { id: "b1", type: "heading_3", heading_3: rich("About the service") },
              { id: "b2", type: "paragraph", paragraph: rich("checkout-api prices carts.") },
              { id: "b3", type: "heading_3", heading_3: rich("Steps") },
              { id: "b4", type: "numbered_list_item", numbered_list_item: rich("Read the trace.") },
            ]),
    });
    const database = { databaseId: "db", dataSourceId: "runbooks", url: "" };
    const runbooks = new NotionRunbooks({
      client,
      databases: async () => ({ runbooks: database, incidentLog: database }),
    });
    expect(await runbooks.search("TypeError in checkout")).toEqual([
      {
        title: "Checkout Crash Triage",
        notionPageId: "page-1",
        steps: ["Read the trace."],
        about: "checkout-api prices carts.",
      },
    ]);
  });
});
