import type { Incident, Proposal } from "@oncall-hud/protocol/v2";
import {
  FIX,
  fixtures,
  LONG_RUNBOOK,
  REVERT,
  ROLLBACK,
  SERIES,
  SUSPECT,
} from "../src/test-fixtures";

export { FIX, LONG_RUNBOOK, REVERT, ROLLBACK, SERIES, SUSPECT };

/** Opened twelve minutes ago, so the merge (5 min in) and the end of its watch (10 min in) are in
 * the past and the clock on the lens agrees with every time a card shows. */
export const OPENED_AT = Date.now() - 12 * 60_000;

const f = fixtures(OPENED_AT);
export const { stages, closed } = f;

/** A board as the hub sends it, built now. */
export const board: typeof f.board = (incidents, options = {}) =>
  f.board(incidents, { serverTime: Date.now(), ...options });

export const incident = f.incident;

export const STANDBY = board([], {
  recent: [closed(stages.resolved, "INC-203")],
});

/** Diagnosing with `count` steps, all done except the last, which is running. */
export function diagnosing(count: number): Incident {
  const steps = stages.diagnosing.steps
    .slice(0, count)
    .map((s, i) => ({ ...s, status: i === count - 1 ? ("running" as const) : ("done" as const) }));
  return incident({ ...stages.diagnosing, steps });
}

/** The other incidents of a busy board. */
export const OTHERS = {
  search: incident(stages.queued, {
    incidentId: "INC-216",
    service: "search-api",
    errorRateSeries: [1, 3],
  }),
  billing: incident(stages.readyTwo, {
    incidentId: "INC-213",
    service: "billing-worker",
    errorRateSeries: [2, 6, 9],
  }),
  cart: incident(
    {
      ...stages.readyTwo,
      fix: { status: "retesting", proposal: FIX, mergedBy: "INC-207" },
      revert: { status: "preparing", commit: SUSPECT },
    },
    { incidentId: "INC-210", service: "cart-api", errorRateSeries: [5, 9] },
  ),
  diagnosing: incident(stages.diagnosing, {
    incidentId: "INC-215",
    errorRateSeries: [0, 3, 18, 42],
  }),
  watching: incident(
    { ...stages.watching, watchUntil: Date.now() + 192_000 },
    { incidentId: "INC-218", errorRateSeries: [61, 12, 0] },
  ),
};

/** The longest lines the protocol allows: 38 and 42 characters. */
export const LONGEST_CAUSE = "Null cart.items from v2.14.3 (cart.ts)";
export const LONGEST_FIX = "Guard empty cart.items -> return 400 (PR3)";

export const FIX_TWEAKED: Proposal = {
  ...FIX,
  summary: "Log a warning to Sentry, then return 400",
  tests: { ...FIX.tests, kind: "counted", command: "npm test", passed: 19, total: 19 },
  pullRequest: { ...FIX.pullRequest, headSha: "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0" },
};

/** The detail the real agent produced for the empty-cart fix, with its tabs and a wide test line. */
export const PR_DETAIL: NonNullable<Proposal["pullRequest"]["detail"]> = {
  title: "Skip the first-item promotion for empty carts",
  files: [
    { path: "src/checkout.ts", additions: 1, deletions: 1 },
    { path: "test/empty-cart.test.ts", additions: 7, deletions: 0 },
  ],
  lines: [
    "src/checkout.ts +1 -1",
    "@@ line 67",
    " export function firstItemPromotion(cart: Cart): number {",
    "   const first = cart.items[0];",
    "-  if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
    "+  if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
    "   return Math.round((first.price * FIRST_ITEM_PROMO_PERCENT) / 100);",
    " }",
    "test/empty-cart.test.ts +7 -0",
    "@@ line 1",
    '+import assert from "node:assert/strict";',
    '+import { it } from "node:test";',
    '+import { priceCart } from "../src/checkout.ts";',
    "+",
    '+it("prices an empty cart without a promotion", () => {',
    '+\tassert.equal(priceCart({ id: "c", items: [] }).promotion, 0); // ✓ 🚨',
    "+});",
  ],
  omittedLines: 0,
};

export const FIX_WITH_DETAIL: Proposal = {
  ...FIX,
  pullRequest: { ...FIX.pullRequest, detail: PR_DETAIL },
};
