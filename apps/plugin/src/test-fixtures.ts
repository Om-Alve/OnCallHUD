import type {
  BoardMessage,
  ClosedStage,
  Incident,
  MergedChange,
  Proposal,
  ReadyStage,
  RecentIncident,
  RegressedStage,
  Stage,
  TestRun,
} from "@oncall-hud/protocol";
import { type AppState, initialState } from "./state";
import { type Card, type Lens, openCard } from "./view";

/** A local wall-clock time on the day of the demo, so clock text is the same in every time zone. */
export const at = (h: number, m: number, s = 0) => new Date(2026, 10, 25, h, m, s).getTime();

export const SHA = {
  main: "1111111111111111111111111111111111111111",
  mainAfter: "2222222222222222222222222222222222222222",
  fix: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
  fixRevised: "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0",
  revert: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  suspect: "3f2a1c9b8e7d6c5b4a39281706f5e4d3c2b1a090",
  merge: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  rollback: "6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a",
  rollbackMerge: "7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b",
} as const;

export const counted = (passed: number, total = passed): TestRun => ({
  kind: "counted",
  command: "npm test",
  passed,
  total,
});

export function proposal(
  summary: string,
  number: number,
  headSha: string,
  overrides: Partial<Proposal> = {},
): Proposal {
  return {
    summary,
    pullRequest: {
      number,
      url: `https://github.com/acme/checkout-api/pull/${number}`,
      branch: `oncall/inc-212-${number}`,
      status: "DRAFT",
      headSha,
    },
    tests: counted(18),
    testedOn: SHA.main,
    ...overrides,
  };
}

export const PR_DETAIL: NonNullable<Proposal["pullRequest"]["detail"]> = {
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

/** The agent's text arrives with "->", which the lens draws as an arrow. */
export const FIX = proposal("Guard empty cart -> return 400", 41, SHA.fix);
export const FIX_WITH_DETAIL: Proposal = {
  ...FIX,
  pullRequest: { ...FIX.pullRequest, detail: PR_DETAIL },
};
export const REVERT = proposal("Revert 3f2a1c9 Add first-item promotion", 42, SHA.revert, {
  tests: counted(17),
});
export const ROLLBACK = proposal("Revert PR #41 Guard empty cart", 44, SHA.rollback, {
  testedOn: SHA.merge,
});
export const SUSPECT = { sha: SHA.suspect, subject: "Add first-item promotion" };

export const RUNBOOK: NonNullable<Incident["runbook"]> = {
  title: "Null Cart Guard",
  notionPageId: "runbook-4",
  steps: [
    "Confirm errors started with the last deploy",
    "Guard empty cart and return 400",
    "Watch the error rate return to baseline",
  ],
  checkedSteps: [0],
};

export const LONG_RUNBOOK: NonNullable<Incident["runbook"]> = {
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

export const ISSUE: Incident["issues"][number] = {
  issueId: "7867363950",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "POST /checkout",
  url: "https://acme.sentry.io/issues/7867363950/",
  level: "error",
  events: 1,
  firstSeenAt: 0,
  lastSeenAt: 0,
};

export const SERIES = [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42];
export const ROOT_CAUSE = "Empty cart reaches firstItemPromotion";

/**
 * One sample of every stage, for incidents opened at `opened`. The tests use fixed times; the
 * simulator scenarios use times near now, so the lens clock and the incident agree.
 */
export function fixtures(opened: number) {
  const ready: ReadyStage = {
    phase: "ready",
    rootCause: ROOT_CAUSE,
    fix: { status: "tested", proposal: FIX },
  };
  const readyTwo: ReadyStage = {
    ...ready,
    revert: { status: "tested", commit: SUSPECT, proposal: REVERT },
  };
  const mergedFix: MergedChange = {
    kind: "fix",
    proposal: { ...FIX, pullRequest: { ...FIX.pullRequest, status: "MERGED" } },
    mergeSha: SHA.merge,
    mergedAt: opened + 5 * 60_000,
  };
  const regressed: RegressedStage = {
    phase: "regressed",
    merged: mergedFix,
    rollback: { status: "tested", proposal: ROLLBACK },
    eventsSinceMerge: 12,
  };
  const stages = {
    queued: { phase: "queued", queuedAt: opened },
    diagnosing: {
      phase: "diagnosing",
      startedAt: opened,
      steps: [
        { id: "trace", label: "Pulled stack trace (checkout.ts:70)", status: "done" },
        { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)", status: "done" },
        { id: "fix", label: "Claude drafting fix & running test suite...", status: "running" },
      ],
    },
    ready,
    readyTwo,
    undo_window: {
      phase: "undo_window",
      accepted: { kind: "fix", before: readyTwo },
      undoDeadline: opened + 6 * 60_000 + 3000,
    },
    merging: { phase: "merging", accepted: { kind: "fix", before: readyTwo } },
    watching: {
      phase: "watching",
      merged: mergedFix,
      watchUntil: mergedFix.mergedAt + 5 * 60_000,
      eventsSinceMerge: 0,
    },
    regressed,
    resolved: { phase: "resolved", merged: mergedFix, resolvedAt: mergedFix.mergedAt + 5 * 60_000 },
    rejected: { phase: "escalated", reason: "rejected", escalatedAt: opened + 3 * 60_000 },
    kept: {
      phase: "escalated",
      reason: "kept_after_regression",
      escalatedAt: opened + 9 * 60_000,
      merged: mergedFix,
    },
    rolledBack: {
      phase: "escalated",
      reason: "rolled_back",
      escalatedAt: opened + 9 * 60_000,
      merged: mergedFix,
      rollback: {
        kind: "rollback",
        proposal: { ...ROLLBACK, pullRequest: { ...ROLLBACK.pullRequest, status: "MERGED" } },
        mergeSha: SHA.rollbackMerge,
        mergedAt: opened + 9 * 60_000,
      },
    },
    failed: {
      phase: "failed",
      reason: "Tests still fail after 3 attempts: cart.test.ts expects a 200 for an empty cart",
      failedAt: opened + 2 * 60_000,
    },
  } satisfies Record<string, Stage>;

  function incident<S extends Stage>(
    stage: S,
    overrides: Partial<Incident> = {},
  ): Incident & { stage: S } {
    return {
      incidentId: "INC-212",
      service: "checkout-api",
      severity: "P1",
      repository: "acme/checkout-api",
      groupKey:
        "suspect|checkout-api|checkout-api@2.14.3|/srv/checkout-api/src/checkout.ts|firstItemPromotion",
      issues: [{ ...ISSUE, firstSeenAt: opened, lastSeenAt: opened }],
      errorRateSeries: SERIES,
      openedAt: opened,
      runbook: RUNBOOK,
      main: { sha: SHA.main },
      ...overrides,
      stage,
    } as Incident & { stage: S };
  }

  function closed(stage: ClosedStage, incidentId = "INC-212"): RecentIncident {
    return { incidentId, service: "checkout-api", stage };
  }

  function board(
    incidents: Incident[],
    options: { recent?: RecentIncident[]; serverTime?: number; agents?: number } = {},
  ): BoardMessage {
    return {
      type: "BOARD",
      serverTime: options.serverTime ?? opened + 6 * 60_000,
      services: ["checkout-api", "auth-api", "worker"],
      agents: {
        running: options.agents ?? incidents.filter((i) => i.stage.phase === "diagnosing").length,
        max: 2,
      },
      incidents,
      recent: options.recent ?? [],
    };
  }

  return { stages, incident, closed, board, mergedFix };
}

export const OPENED = at(19, 14);
export const NOW = at(19, 20);
const atOpened = fixtures(OPENED);
export const { stages, incident, closed, board, mergedFix } = atOpened;

export const STANDBY = board([], {
  recent: [closed(stages.resolved, "INC-203")],
});

/** An issue of its own, as Sentry names it. */
export function issueOf(
  issueId: string,
  title: string,
  culprit: string,
): Incident["issues"][number] {
  return { ...ISSUE, issueId, title, culprit, url: `https://acme.sentry.io/issues/${issueId}/` };
}

/**
 * The other incidents of a busy board, besides INC-212: each its own problem, with its own alert
 * and, once diagnosed, its own cause, as an engineer would see them side by side.
 */
export function othersOf({ stages, incident }: ReturnType<typeof fixtures>) {
  return {
    billing: incident(
      { ...stages.readyTwo, rootCause: "Retry charges twice on gateway timeout" },
      {
        incidentId: "INC-213",
        service: "billing-worker",
        issues: [
          issueOf("7867364201", "DuplicateChargeError: charge already captured", "chargeInvoice"),
        ],
        errorRateSeries: [2, 6, 9],
      },
    ),
    cart: incident(
      {
        ...stages.readyTwo,
        rootCause: "Stale price cache on currency switch",
        fix: { status: "retesting", proposal: FIX, mergedBy: "INC-207" },
        revert: { status: "preparing", commit: SUSPECT },
      },
      {
        incidentId: "INC-210",
        service: "cart-api",
        issues: [issueOf("7867364202", "TypeError: rates[currency] is undefined", "GET /cart")],
        errorRateSeries: [5, 9],
      },
    ),
    search: incident(stages.queued, {
      incidentId: "INC-216",
      service: "search-api",
      issues: [issueOf("7867364203", "TimeoutError: query exceeded 5000 ms", "GET /search")],
      errorRateSeries: [1, 3],
    }),
    diagnosing: incident(stages.diagnosing, {
      incidentId: "INC-215",
      issues: [
        issueOf(
          "7867364204",
          "TypeError: Cannot read properties of null (reading 'zip')",
          "POST /checkout/shipping",
        ),
      ],
      errorRateSeries: [0, 3, 18, 42],
    }),
  };
}

export const OTHERS = othersOf(atOpened);

export function stateWith(lens: Lens, board: BoardMessage | null, now = NOW): AppState {
  return {
    ...initialState(now),
    connection: "online",
    board,
    lens,
    clockOffset: board === null ? 0 : board.serverTime - now,
  };
}

/** The lens focused on `incident` with fresh navigation, or with `nav` for its phase. */
export function focusOn(incident: Incident, nav?: unknown, seen: string[] = []): Lens {
  const card = openCard(incident, null);
  const focus = (nav === undefined ? card : { ...card, nav }) as Card;
  return { focus, inboxCursor: null, seen: new Set(seen) };
}

/** An AppState showing the card of the first incident on `board`, live, at NOW. */
export function onCard(
  board: BoardMessage,
  nav?: unknown,
  seen: string[] = [],
  now = NOW,
): AppState {
  const first = board.incidents[0] as Incident;
  return stateWith(focusOn(first, nav, seen), board, now);
}
