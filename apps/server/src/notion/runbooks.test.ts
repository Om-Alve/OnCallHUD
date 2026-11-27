import { describe, expect, it } from "vitest";
import { type Runbook, rankRunbooks } from "./runbooks";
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

  it.each(["the quick brown fox", "error", "checkout-api"])("returns nothing for %j", (query) => {
    expect(titles(query)).toEqual([]);
  });
});
