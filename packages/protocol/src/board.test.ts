import { describe, expect, it } from "vitest";
import { pendingWork, workKey } from "./board";
import type { Incident } from "./incident";
import { fix, incident, readyStage, samples, stages, T0 } from "./test-fixtures";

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

describe("pendingWork", () => {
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
