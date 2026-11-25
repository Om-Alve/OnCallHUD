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
  it("ranks Null Cart Guard first for the checkout TypeError", () => {
    expect(
      titles(
        "TypeError: Cannot read properties of undefined (reading 'price') firstItemPromotion src/checkout.ts",
      ),
    ).toEqual(["Null Cart Guard"]);
  });

  it("ranks the payment runbook first for a gateway 504", () => {
    expect(titles("upstream connect error payment gateway 504")[0]).toBe(
      "Payment Gateway Timeouts",
    );
  });

  it("matches on title words and service together", () => {
    expect(titles("checkout-api connection pool exhausted")).toEqual([
      "Database Connection Pool Exhaustion",
    ]);
  });

  it.each(["the quick brown fox", "error", "checkout-api"])("returns nothing for %j", (query) => {
    expect(titles(query)).toEqual([]);
  });
});

describe("NotionRunbooks", () => {
  it("loads runbooks with their numbered steps and caches them for a minute", async () => {
    const requests: string[] = [];
    let now = 0;
    const fetch = async (url: string, init: RequestInit) => {
      const path = url.replace("https://api.notion.com/v1", "");
      requests.push(`${init.method} ${path}`);
      if (path === "/data_sources/ds-runbooks/query") {
        return Response.json({
          has_more: false,
          next_cursor: null,
          results: [
            {
              id: "rb-1",
              url: "https://app.notion.com/p/rb-1",
              properties: {
                Runbook: { type: "title", title: [{ plain_text: "Null Cart Guard" }] },
                Service: { type: "select", select: { name: "checkout-api" } },
                Signatures: { type: "multi_select", multi_select: [{ name: "price" }] },
              },
            },
          ],
        });
      }
      return Response.json({
        has_more: false,
        next_cursor: null,
        results: [
          { id: "b1", type: "heading_3", heading_3: { rich_text: [{ plain_text: "Steps" }] } },
          {
            id: "b2",
            type: "numbered_list_item",
            numbered_list_item: { rich_text: [{ plain_text: "Check the cart payload" }] },
          },
          {
            id: "b3",
            type: "numbered_list_item",
            numbered_list_item: { rich_text: [{ plain_text: "Guard and return 400" }] },
          },
        ],
      });
    };
    const runbooks = new NotionRunbooks({
      client: new NotionClient({ token: "t", fetch }),
      databases: async () => ({
        runbooks: { databaseId: "db-rb", dataSourceId: "ds-runbooks", url: "" },
        incidentLog: { databaseId: "db-il", dataSourceId: "ds-log", url: "" },
      }),
      now: () => now,
    });

    const expected = [
      {
        title: "Null Cart Guard",
        notionPageId: "rb-1",
        steps: ["Check the cart payload", "Guard and return 400"],
      },
    ];
    expect(await runbooks.search("reading 'price'")).toEqual(expected);
    now = 59_000;
    expect(await runbooks.search("price is undefined")).toEqual(expected);
    expect(await runbooks.search("the quick brown fox")).toEqual([]);
    expect(requests).toEqual([
      "POST /data_sources/ds-runbooks/query",
      "GET /blocks/rb-1/children?page_size=100",
    ]);
    now = 61_000;
    await runbooks.search("price");
    expect(requests).toHaveLength(4);
  });
});
