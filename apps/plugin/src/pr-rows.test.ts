import { describe, expect, it } from "vitest";
import { prRows } from "./pr-rows";
import { lastPrLine } from "./view";

const detail = (lines: string[], omittedLines = 0) => ({
  title: "Skip the promotion for an empty cart",
  files: [{ path: "src/checkout.ts", additions: 1, deletions: 1 }],
  lines,
  omittedLines,
});

describe("prRows", () => {
  it("wraps a changed line that is too wide and cuts a context line", () => {
    const rows = prRows(
      detail([
        "src/checkout.ts +1 -1",
        "@@ line 67",
        " export function firstItemPromotion(cart: Cart, options: PromotionOptions): number {",
        "-  if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
        "+  if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
      ]),
    );
    expect(rows).toEqual([
      { tier: "bright", marker: "■", text: "src/checkout.ts +1 -1 · line 67" },
      {
        tier: "context",
        marker: "",
        text: "export function firstItemPromotion(cart: Cart, options: P…",
      },
      {
        tier: "removed",
        marker: "-",
        text: " if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return",
      },
      { tier: "removed", marker: "", text: "     0;" },
      {
        tier: "bright",
        marker: "+",
        text: " if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE)",
      },
      { tier: "bright", marker: "", text: "     return 0;" },
    ]);
  });

  it("gives a line at most three rows and cuts the last", () => {
    const rows = prRows(detail([`+const words = [${'"lorem", '.repeat(30)}];`]));
    expect(rows.map((row) => row.marker)).toEqual(["+", "", ""]);
    expect(rows[2]?.text.endsWith("…")).toBe(true);
  });

  it("keeps a row for the start of a file's later hunks", () => {
    const rows = prRows(detail(["a.ts +2 -0", "@@ line 3", "+one", "@@ line 40", "+two"]));
    expect(rows.map((row) => row.text)).toEqual([
      "a.ts +2 -0 · line 3",
      "one",
      "@@ line 40",
      "two",
    ]);
  });

  it("scrolls by rows, counting the wrapped ones and the line for what was left out", () => {
    const long = "+  if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;";
    expect(
      lastPrLine(
        detail(
          Array.from({ length: 5 }, () => long),
          12,
        ),
      ),
    ).toBe(5);
  });
});
