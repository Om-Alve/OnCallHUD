import type {
  AlertFacts,
  CommitRef,
  Incident,
  Issue,
  MergedChange,
  Phase,
  Proposal,
  ReadyStage,
  RegressedStage,
  Stage,
  StageIn,
} from "./incident";

export const T0 = 1_795_625_962_000;

export const SHA = {
  mainBefore: "1111111111111111111111111111111111111111",
  mainAfter: "2222222222222222222222222222222222222222",
  fixHead: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
  fixRevised: "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0",
  revertHead: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  suspect: "3f2a1c9b8e7d6c5b4a39281706f5e4d3c2b1a090",
  merge: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  rollbackHead: "6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a",
  rollbackMerge: "7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b",
} as const;

export const alert: AlertFacts = {
  issueId: "7867363950",
  service: "checkout-api",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "POST /checkout",
  issueUrl: "https://acme.sentry.io/issues/7867363950/",
  level: "error",
  environment: "production",
  release: "checkout-api@2.14.3",
  firstSeenAt: T0,
  stack: [
    {
      file: "/srv/checkout-api/src/checkout.ts",
      line: 70,
      function: "firstItemPromotion",
      inApp: true,
    },
    { file: "/srv/checkout-api/src/checkout.ts", line: 76, function: "priceCart", inApp: true },
    { file: "/srv/checkout-api/src/app.ts", line: 69, function: "<anonymous>", inApp: true },
    {
      file: "/srv/checkout-api/node_modules/router/lib/layer.js",
      line: 158,
      function: "<anonymous>",
      inApp: false,
    },
  ],
};

export const issue: Issue = {
  issueId: alert.issueId,
  title: alert.title,
  culprit: alert.culprit,
  url: alert.issueUrl,
  level: "error",
  events: 1,
  firstSeenAt: T0,
  lastSeenAt: T0,
};

export const secondIssue: Issue = {
  issueId: "7867363999",
  title: "TypeError: Cannot read properties of undefined (reading 'length')",
  culprit: "POST /checkout/preview",
  url: "https://acme.sentry.io/issues/7867363999/",
  level: "error",
  events: 4,
  firstSeenAt: T0 + 20_000,
  lastSeenAt: T0 + 50_000,
};

function proposal(
  summary: string,
  number: number,
  headSha: string,
  testedOn: string = SHA.mainBefore,
): Proposal {
  return {
    summary,
    pullRequest: {
      number,
      url: `https://github.com/acme/checkout-api/pull/${number}`,
      branch: `oncall/inc-204-${number}`,
      status: "DRAFT",
      headSha,
    },
    tests: { kind: "counted", command: "npm test", passed: 18, total: 18 },
    testedOn,
  };
}

export const fix = proposal("Guard empty cart → return 400", 41, SHA.fixHead);
export const revisedFix = proposal("Warn to Sentry, then return 400", 41, SHA.fixRevised);
export const suspectCommit: CommitRef = { sha: SHA.suspect, subject: "Add first-item promotion" };
export const revert = proposal("Revert 3f2a1c9 Add first-item promotion", 42, SHA.revertHead);
export const rollback = proposal("Revert PR #41 Guard empty cart", 44, SHA.rollbackHead, SHA.merge);

export const mergedFix: MergedChange = {
  kind: "fix",
  proposal: { ...fix, pullRequest: { ...fix.pullRequest, status: "MERGED" } },
  mergeSha: SHA.merge,
  mergedAt: T0 + 60_000,
};

export const readyStage: ReadyStage = {
  phase: "ready",
  rootCause: "Empty cart reaches firstItemPromotion",
  fix: { status: "tested", proposal: fix },
  revert: { status: "preparing", commit: suspectCommit },
};

export const regressedStage: RegressedStage = {
  phase: "regressed",
  merged: mergedFix,
  rollback: { status: "tested", proposal: rollback },
  eventsSinceMerge: 12,
};

export const stages: { [P in Phase]: StageIn<P> } = {
  queued: { phase: "queued", queuedAt: T0 },
  diagnosing: {
    phase: "diagnosing",
    startedAt: T0 + 1000,
    steps: [{ id: "trace", label: "Pulled stack trace", status: "done" }],
  },
  ready: readyStage,
  undo_window: {
    phase: "undo_window",
    accepted: { kind: "fix", before: readyStage },
    undoDeadline: T0 + 50_000,
  },
  merging: { phase: "merging", accepted: { kind: "fix", before: readyStage } },
  watching: {
    phase: "watching",
    merged: mergedFix,
    watchUntil: T0 + 360_000,
    eventsSinceMerge: 0,
  },
  regressed: regressedStage,
  resolved: { phase: "resolved", merged: mergedFix, resolvedAt: T0 + 360_000 },
  escalated: { phase: "escalated", reason: "rejected", escalatedAt: T0 + 40_000 },
  failed: { phase: "failed", reason: "Agent could not reproduce", failedAt: T0 + 30_000 },
};

export function incident(stage: Stage, overrides: Partial<Incident> = {}): Incident {
  return {
    incidentId: "INC-204",
    service: "checkout-api",
    severity: "P1",
    repository: "acme/checkout-api",
    groupKey:
      "suspect|checkout-api|checkout-api@2.14.3|/srv/checkout-api/src/checkout.ts|firstItemPromotion",
    issues: [issue],
    errorRateSeries: [0, 3, 18, 42],
    openedAt: T0,
    stage,
    ...overrides,
  };
}

export const samples: { [P in Phase]: Incident } = Object.fromEntries(
  Object.entries(stages).map(([phase, stage]) => [phase, incident(stage)]),
) as { [P in Phase]: Incident };

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** A deep-frozen copy, so a test fails if the code under test mutates its input. */
export function frozen<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T);
}
