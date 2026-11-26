import type { Diagnosis, IncidentIn, PullRequestDetail, ServerMessage } from "@oncall-hud/protocol";
import { type AppState, initialState } from "./state";
import type { StandbySnapshot, View } from "./view";

/** A local wall-clock time on the day of the demo, so clock text is the same in every time zone. */
export const at = (h: number, m: number, s = 0) => new Date(2026, 10, 25, h, m, s).getTime();

export const OPENED = at(19, 14);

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
    checkedSteps: [0],
  },
};

const common = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1" as const,
  sentryIssueUrl: "https://sentry.io/issues/4711/",
  errorRateSeries: [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42],
  openedAt: OPENED,
};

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

export const triaging: IncidentIn<"triaging"> = {
  ...common,
  phase: "triaging",
  steps: [
    { id: "trace", label: "Pulled stack trace (checkout.ts:84)", status: "done" },
    { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)", status: "done" },
    { id: "fix", label: "Claude drafting fix & running test suite...", status: "running" },
  ],
};

export const ready: IncidentIn<"ready"> = { ...common, phase: "ready", diagnosis: DIAGNOSIS };

export const PR_DETAIL: PullRequestDetail = {
  title: "Guard the empty cart",
  files: [
    { path: "src/checkout.ts", additions: 3, deletions: 1 },
    { path: "test/checkout.test.ts", additions: 4, deletions: 0 },
  ],
  lines: [
    "src/checkout.ts +3 -1",
    "@@ line 82",
    "   const total = priceCart(cart);",
    "-  const first = cart.items[0].price;",
    "+  if (cart.items.length === 0) {",
    '+    throw new HttpError(400, "Cart is empty");',
    "+  }",
    "test/checkout.test.ts +4 -0",
    "@@ line 40",
    '+it("rejects an empty cart with 400", () => {',
    '+  const cart = { id: "c", items: [] };',
    "+  assert.throws(() => checkout(cart), /Cart is empty/);",
    "+});",
  ],
  omittedLines: 0,
};

export const readyWithDetail: IncidentIn<"ready"> = {
  ...ready,
  diagnosis: {
    ...DIAGNOSIS,
    pullRequest: { ...DIAGNOSIS.pullRequest, detail: PR_DETAIL },
  },
};

export const readyWithoutRunbook: IncidentIn<"ready"> = {
  ...ready,
  diagnosis: {
    rootCauseOneLiner: DIAGNOSIS.rootCauseOneLiner,
    proposedFixOneLiner: DIAGNOSIS.proposedFixOneLiner,
    pullRequest: DIAGNOSIS.pullRequest,
  },
};

export const tweaking: IncidentIn<"tweaking"> = {
  ...common,
  phase: "tweaking",
  diagnosis: DIAGNOSIS,
  instruction: "Also log a warning to Sentry before returning 400",
};

export const undoWindow: IncidentIn<"undo_window"> = {
  ...common,
  phase: "undo_window",
  diagnosis: DIAGNOSIS,
  undoDeadline: at(19, 20, 3),
};

export const executing: IncidentIn<"executing"> = {
  ...common,
  phase: "executing",
  diagnosis: DIAGNOSIS,
};

export const resolved: IncidentIn<"resolved"> = {
  ...common,
  phase: "resolved",
  diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, status: "MERGED" } },
  resolvedAt: at(19, 20, 14) + 400,
};

export const escalated: IncidentIn<"escalated"> = {
  ...common,
  phase: "escalated",
  diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, status: "CLOSED" } },
  escalatedAt: at(19, 17, 40),
};

export const failed: IncidentIn<"failed"> = {
  ...common,
  phase: "failed",
  reason: "Tests still fail after 3 attempts: cart.test.ts expects a 200 for an empty cart",
};

export const standby: StandbySnapshot = {
  type: "STANDBY",
  serverTime: at(19, 20),
  services: ["checkout-api", "auth-api", "worker"],
  recent: [
    { incidentId: "INC-203", service: "checkout-api", outcome: "resolved", closedAt: at(18, 2) },
  ],
};

export const update = (
  incident: Extract<ServerMessage, { type: "INCIDENT_UPDATE" }>["incident"],
  serverTime = at(19, 20),
): Extract<ServerMessage, { type: "INCIDENT_UPDATE" }> => ({
  type: "INCIDENT_UPDATE",
  serverTime,
  incident,
});

export function stateWith(view: View, now = at(19, 20)): AppState {
  return { ...initialState(now), connection: "online", view };
}
