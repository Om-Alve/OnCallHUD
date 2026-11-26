import type {
  Diagnosis,
  Incident,
  IncidentIn,
  ProgressStep,
  PullRequestDetail,
} from "@oncall-hud/protocol";
import type { Snapshot } from "./hub";

export const SERIES = [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42];

export const OPENED_AT = Date.now() - 4 * 60_000;

export const DIAGNOSIS: Diagnosis = {
  rootCauseOneLiner: "Null cart.items in v2.14.3",
  proposedFixOneLiner: "Guard empty cart -> return 400",
  pullRequest: {
    number: 412,
    url: "https://github.com/acme/checkout-api/pull/412",
    branch: "fix/inc-204-null-cart-guard",
    testsPassed: 18,
    testsTotal: 18,
    status: "DRAFT",
    headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
  },
  matchedRunbook: {
    title: "Null Cart Guard",
    notionPageId: "runbook-4",
    steps: [
      "Confirm errors started with the last deploy",
      "Guard empty cart and return 400",
      "Watch the error rate return to baseline",
    ],
    checkedSteps: [],
  },
};

const common = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1" as const,
  sentryIssueUrl: "https://sentry.io/organizations/acme/issues/4711/",
  errorRateSeries: SERIES,
  openedAt: OPENED_AT,
};

export const update = (incident: Incident): Snapshot => ({
  type: "INCIDENT_UPDATE",
  serverTime: Date.now(),
  incident,
});

const STEP_LABELS: Omit<ProgressStep, "status">[] = [
  { id: "trace", label: "Pulled stack trace (checkout.ts:84)" },
  { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)" },
  { id: "fix", label: "Claude drafting fix & running test suite..." },
];

/** Triaging with `count` steps, all done except the last, which is running. */
export function triaging(count: number): IncidentIn<"triaging"> {
  const steps = STEP_LABELS.slice(0, count).map(
    (s, i): ProgressStep => ({ ...s, status: i === count - 1 ? "running" : "done" }),
  );
  return { ...common, phase: "triaging", steps };
}

export function ready(
  overrides: Partial<Omit<IncidentIn<"ready">, "phase">> = {},
): IncidentIn<"ready"> {
  return { ...common, phase: "ready", diagnosis: DIAGNOSIS, ...overrides };
}

export function withRunbookChecked(checkedSteps: number[]): IncidentIn<"ready"> {
  const runbook = DIAGNOSIS.matchedRunbook;
  if (runbook === undefined) throw new Error("fixture has no runbook");
  return ready({ diagnosis: { ...DIAGNOSIS, matchedRunbook: { ...runbook, checkedSteps } } });
}

export function withoutRunbook(): IncidentIn<"ready"> {
  const { matchedRunbook: _runbook, ...diagnosis } = DIAGNOSIS;
  return ready({ diagnosis });
}

/** The longest lines the protocol allows: 38 and 42 characters. */
export const LONGEST_CAUSE = "Null cart.items from v2.14.3 (cart.ts)";
export const LONGEST_FIX = "Guard empty cart.items -> return 400 (PR3)";

export const LONG_RUNBOOK = {
  title: "Checkout 5xx after a deploy",
  notionPageId: "runbook-9",
  steps: [
    "Confirm the error spike lines up with the latest checkout-api deploy",
    "Check the Sentry release health page for the new version",
    "Compare the failing request payloads with yesterday's traffic",
    "Roll back the deploy if more than five percent of checkouts fail",
    "Guard the empty cart path and return a 400 instead of a 500",
    "Add a regression test that posts an empty cart to /checkout",
    "Watch the error rate return to baseline for fifteen minutes",
    "Write up the timeline in the incident channel",
  ],
  checkedSteps: [0, 1],
};

export function tweaking(): IncidentIn<"tweaking"> {
  return {
    ...common,
    phase: "tweaking",
    diagnosis: DIAGNOSIS,
    instruction: "Also log a warning to Sentry before returning 400",
  };
}

export function undoWindow(deadline: number): IncidentIn<"undo_window"> {
  return { ...common, phase: "undo_window", diagnosis: DIAGNOSIS, undoDeadline: deadline };
}

export function executing(): IncidentIn<"executing"> {
  return { ...common, phase: "executing", diagnosis: DIAGNOSIS };
}

export function resolved(): IncidentIn<"resolved"> {
  return {
    ...common,
    phase: "resolved",
    diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, status: "MERGED" } },
    resolvedAt: OPENED_AT + 4 * 60_000 + 12_000,
  };
}

export function escalated(): IncidentIn<"escalated"> {
  return {
    ...common,
    phase: "escalated",
    diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, status: "CLOSED" } },
    escalatedAt: OPENED_AT + 3 * 60_000 + 40_000,
  };
}

export function failed(): IncidentIn<"failed"> {
  return {
    ...common,
    phase: "failed",
    reason: "Tests still fail after 3 attempts: cart.test.ts expects a 200 for an empty cart",
  };
}

export const STANDBY: Snapshot = {
  type: "STANDBY",
  serverTime: Date.now(),
  services: ["checkout-api", "auth-api", "worker"],
  recent: [
    {
      incidentId: "INC-204",
      service: "checkout-api",
      outcome: "resolved",
      closedAt: OPENED_AT + 4 * 60_000,
    },
  ],
};

export function readyTweaked(): IncidentIn<"ready"> {
  return ready({
    diagnosis: {
      ...DIAGNOSIS,
      proposedFixOneLiner: "Log a warning to Sentry, then return 400",
      pullRequest: { ...DIAGNOSIS.pullRequest, testsPassed: 19, testsTotal: 19 },
    },
  });
}

/** The detail the real agent produced for the empty-cart fix, with its tabs and a wide test line. */
export const PR_DETAIL: PullRequestDetail = {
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

export function readyWithDetail(): IncidentIn<"ready"> {
  return ready({
    diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, detail: PR_DETAIL } },
  });
}
