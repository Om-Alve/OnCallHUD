import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agentsRunning,
  agentsToStart,
  compareInbox,
  inbox,
  inboxTier,
  mainMovedEvents,
  needsYou,
  pendingWork,
  RESTART_NOTICES,
  restoreAfterRestart,
  workKey,
} from "./board";
import { type Incident, IncidentSchema, type Phase } from "./incident";
import { type BoardMessage, parseServerMessage } from "./messages";
import {
  fix,
  incident,
  readyStage,
  revert,
  SHA,
  samples,
  secondIssue,
  stages,
  suspectCommit,
  T0,
} from "./test-fixtures";

const GOLDEN = `${import.meta.dirname}/__golden__/board.json`;

function named(id: string, stage: Incident["stage"], overrides: Partial<Incident> = {}): Incident {
  return incident(stage, { incidentId: id, ...overrides });
}

const retesting = named(
  "INC-210",
  { ...readyStage, fix: { status: "retesting", proposal: fix, mergedBy: "INC-207" } },
  { service: "cart-api", errorRateSeries: [5, 9] },
);
const decideP2 = named("INC-211", readyStage, { severity: "P2", errorRateSeries: [80] });
const decideBusy = named("INC-212", readyStage, { errorRateSeries: [90, 120] });
const decideCalm = named("INC-213", readyStage, { errorRateSeries: [4] });
const regressed = named("INC-214", stages.regressed, { errorRateSeries: [1, 2] });
const diagnosing = named("INC-215", stages.diagnosing, { openedAt: T0 + 5000 });
const queuedOld = named("INC-216", stages.queued, { openedAt: T0 + 6000, errorRateSeries: [] });
const queuedP2 = named("INC-217", stages.queued, { severity: "P2", openedAt: T0 + 1000 });
const watching = named("INC-218", stages.watching, { errorRateSeries: [500, 0] });
const acting = named("INC-219", stages.undo_window, { severity: "P2" });
const closed = named("INC-203", stages.resolved);

const everyone = [
  queuedP2,
  watching,
  decideCalm,
  closed,
  retesting,
  diagnosing,
  regressed,
  decideP2,
  queuedOld,
  acting,
  decideBusy,
];

describe("inbox order", () => {
  it("puts what needs the engineer first, then severity, then error rate", () => {
    expect(inbox(everyone).map((i) => i.incidentId)).toEqual([
      "INC-219", // acting: the engineer just accepted it
      "INC-212", // decide, P1, peak 120
      "INC-213", // decide, P1, peak 4 (opened earlier than INC-214)
      "INC-214", // decide (regressed), P1, peak 2
      "INC-211", // decide, P2
      "INC-210", // waiting: re-testing
      "INC-215", // diagnosing
      "INC-216", // queued P1
      "INC-217", // queued P2
      "INC-218", // watching
    ]);
  });

  it("is total: ties fall back to the older incident, then the id", () => {
    const a = named("INC-300", readyStage);
    const b = named("INC-301", readyStage);
    expect(compareInbox(a, b)).toBeLessThan(0);
    expect(compareInbox(b, a)).toBeGreaterThan(0);
    expect(compareInbox(a, { ...a })).toBe(0);
  });

  it.each([
    ["queued", "queued"],
    ["diagnosing", "diagnosing"],
    ["ready", "decide"],
    ["undo_window", "acting"],
    ["merging", "acting"],
    ["watching", "watching"],
    ["regressed", "decide"],
    ["resolved", null],
    ["escalated", null],
    ["failed", null],
  ] as const)("%s is in tier %s", (phase, tier) => {
    expect(inboxTier(samples[phase as Phase])).toBe(tier);
  });

  it("a ready incident with nothing acceptable and nothing running still needs the engineer", () => {
    const stuck = incident({
      ...readyStage,
      fix: { status: "failed", proposal: fix, reason: "conflicts" },
      revert: { status: "failed", commit: suspectCommit, reason: "conflicts" },
    });
    expect(needsYou(stuck)).toBe(true);
    expect(needsYou(retesting)).toBe(false);
  });
});

describe("agent limit", () => {
  it("starts the most urgent queued incidents up to the limit", () => {
    expect(agentsRunning(everyone)).toBe(1);
    expect(agentsToStart(everyone, 2)).toEqual(["INC-216"]);
    expect(agentsToStart(everyone, 3)).toEqual(["INC-216", "INC-217"]);
    expect(agentsToStart(everyone, 1)).toEqual([]);
  });
});

describe("mainMovedEvents", () => {
  it("tells every other open incident on the same repository", () => {
    const other = named("INC-220", readyStage, { repository: "acme/web" });
    const events = mainMovedEvents([decideBusy, decideCalm, other, closed], {
      incidentId: "INC-212",
      repository: "acme/checkout-api",
      mergeSha: SHA.merge,
    });
    expect(events).toEqual([
      {
        incidentId: "INC-213",
        event: { type: "main_moved", main: { sha: SHA.merge, mergedBy: "INC-212" } },
      },
    ]);
  });
});

describe("pendingWork", () => {
  it.each([
    ["queued", []],
    ["diagnosing", [{ kind: "diagnose" }]],
    ["ready", [{ kind: "prepare", proposal: "revert", revertOf: SHA.suspect }]],
    [
      "undo_window",
      [
        { kind: "undo_timer", deadline: T0 + 50_000 },
        { kind: "prepare", proposal: "revert", revertOf: SHA.suspect },
      ],
    ],
    [
      "merging",
      [
        { kind: "merge", proposal: "fix" },
        { kind: "prepare", proposal: "revert", revertOf: SHA.suspect },
      ],
    ],
    ["watching", [{ kind: "watch", until: T0 + 360_000 }]],
    ["regressed", []],
    ["resolved", []],
    ["escalated", []],
    ["failed", []],
  ] as const)("%s needs %o", (phase, work) => {
    expect(pendingWork(samples[phase as Phase])).toEqual(work);
  });

  it("names revisions, re-tests and rollbacks", () => {
    const busy = incident({
      ...readyStage,
      fix: { status: "revising", proposal: fix, instruction: "log it", via: "voice" },
      revert: { status: "retesting", commit: suspectCommit, proposal: revert },
    });
    expect(pendingWork(busy)).toEqual([
      { kind: "revise", instruction: "log it", via: "voice" },
      { kind: "retest", proposal: "revert" },
    ]);
    const rolling = incident({ ...stages.regressed, rollback: { status: "preparing" } });
    expect(pendingWork(rolling)).toEqual([
      { kind: "prepare", proposal: "rollback", revertOf: SHA.merge },
    ]);
  });

  it("gives each piece of one incident's work its own key", () => {
    for (const one of [...everyone, samples.undo_window, samples.merging]) {
      const keys = pendingWork(one).map(workKey);
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(workKey({ kind: "retest", proposal: "fix" })).not.toBe(
      workKey({ kind: "retest", proposal: "revert" }),
    );
  });
});

describe("restoreAfterRestart", () => {
  it("queues a diagnosis again, at its original place", () => {
    expect(restoreAfterRestart(samples.diagnosing).stage).toEqual({
      phase: "queued",
      queuedAt: T0,
    });
  });

  it("drops a revision in flight and says so", () => {
    const revising = incident({
      ...readyStage,
      fix: { status: "revising", proposal: fix, instruction: "log it" },
    });
    expect(restoreAfterRestart(revising).stage).toEqual({
      ...readyStage,
      notice: RESTART_NOTICES.revisionLost,
    });
  });

  it("never merges after a restart: the undo window reopens the stage before the accept", () => {
    expect(restoreAfterRestart(samples.undo_window).stage).toEqual({
      ...readyStage,
      notice: RESTART_NOTICES.acceptLost,
    });
  });

  it.each(["queued", "merging", "watching", "regressed"] as const)(
    "keeps %s as stored",
    (phase) => {
      expect(restoreAfterRestart(samples[phase])).toEqual(samples[phase]);
    },
  );

  it("always yields a valid incident", () => {
    for (const sample of Object.values(samples)) {
      expect(IncidentSchema.safeParse(restoreAfterRestart(sample)).success).toBe(true);
    }
  });
});

describe("the golden BOARD message", () => {
  it("is the wire form of a busy board and parses", () => {
    const grouped = named("INC-212", readyStage, {
      issues: [samples.ready.issues[0] as Incident["issues"][number], secondIssue],
      errorRateSeries: [0, 3, 18, 42, 61, 58],
      runbook: {
        title: "Null Cart Guard",
        notionPageId: "runbook-4",
        steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
        checkedSteps: [0],
      },
    });
    const uncounted = named(
      "INC-213",
      {
        ...readyStage,
        fix: {
          status: "tested",
          proposal: { ...fix, tests: { kind: "uncounted", command: "make check" } },
        },
        revert: { status: "tested", commit: suspectCommit, proposal: revert },
      },
      { service: "billing-worker", repository: "acme/billing", errorRateSeries: [2, 6, 9] },
    );
    const board: BoardMessage = {
      type: "BOARD",
      serverTime: T0 + 90_000,
      services: ["checkout-api", "cart-api", "billing-worker"],
      agents: { running: 1, max: 2 },
      incidents: inbox([queuedOld, retesting, grouped, diagnosing, uncounted, watching]),
      recent: [
        { incidentId: "INC-203", service: "checkout-api", outcome: "resolved", closedAt: T0 - 1 },
      ],
    };
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN, `${JSON.stringify(board, null, 2)}\n`);
    }
    // Compared as data: the formatter may lay the file out differently from JSON.stringify.
    const golden: unknown = JSON.parse(readFileSync(GOLDEN, "utf8"));
    expect(golden).toEqual(board);
    expect(parseServerMessage(golden)).toEqual({ ok: true, message: board });
  });
});
