import { describe, expect, it } from "vitest";
import { acceptable } from "./accept";
import type { Incident, Proposal } from "./incident";
import { fix, incident, readyStage, revert, samples, suspectCommit } from "./test-fixtures";

function readyWithFix(proposal: Proposal): Incident {
  return incident({ ...readyStage, fix: { status: "tested", proposal } });
}

describe("acceptable", () => {
  it("allows a tested fix whose counted tests all passed", () => {
    expect(acceptable(samples.ready, "fix")).toEqual({ ok: true, proposal: fix });
  });

  it("allows a fix whose test command passed with no count", () => {
    const uncounted: Proposal = { ...fix, tests: { kind: "uncounted", command: "make check" } };
    expect(acceptable(readyWithFix(uncounted), "fix")).toEqual({ ok: true, proposal: uncounted });
  });

  it.each([
    [{ kind: "counted", command: "npm test", passed: 0, total: 0 }],
    [{ kind: "counted", command: "npm test", passed: 17, total: 18 }],
  ] as const)("refuses a counted run that is not a full pass: %o", (tests) => {
    expect(acceptable(readyWithFix({ ...fix, tests }), "fix")).toEqual({
      ok: false,
      reason: "Not every test passed",
    });
  });

  it.each([
    ["queued", "fix", "Nothing to accept yet"],
    ["diagnosing", "fix", "Nothing to accept yet"],
    ["undo_window", "fix", "Already accepted"],
    ["merging", "revert", "Already accepted"],
    ["watching", "rollback", "Nothing to roll back"],
    ["regressed", "fix", "Already accepted"],
    ["resolved", "fix", "This incident is closed"],
    ["escalated", "fix", "This incident is closed"],
    ["failed", "fix", "This incident is closed"],
    ["ready", "rollback", "Nothing to roll back"],
    ["ready", "revert", "Still preparing and testing"],
  ] as const)("%s refuses %s: %s", (phase, kind, reason) => {
    expect(acceptable(samples[phase], kind)).toEqual({ ok: false, reason });
  });

  it("names the missing proposal", () => {
    const onlyRevert = incident({
      phase: "ready",
      rootCause: readyStage.rootCause,
      revert: { status: "tested", commit: suspectCommit, proposal: revert },
    });
    expect(acceptable(onlyRevert, "fix")).toEqual({
      ok: false,
      reason: "No fix for this incident",
    });
    const onlyFix = incident({
      phase: "ready",
      rootCause: readyStage.rootCause,
      fix: readyStage.fix,
    });
    expect(acceptable(onlyFix, "revert")).toEqual({
      ok: false,
      reason: "No revert for this incident",
    });
  });

  it("explains a revising, re-testing or failed fix", () => {
    const at = (fixSlot: NonNullable<typeof readyStage.fix>) =>
      acceptable(incident({ ...readyStage, fix: fixSlot }), "fix");
    expect(at({ status: "revising", proposal: fix, instruction: "log it" })).toEqual({
      ok: false,
      reason: "The fix is being revised",
    });
    expect(at({ status: "retesting", proposal: fix })).toEqual({
      ok: false,
      reason: "Re-testing on the new main",
    });
    expect(at({ status: "retesting", proposal: fix, mergedBy: "INC-207" })).toEqual({
      ok: false,
      reason: "Re-testing: INC-207 merged first",
    });
    expect(at({ status: "failed", proposal: fix, reason: "conflicts" })).toEqual({
      ok: false,
      reason: "Failed: conflicts",
    });
  });

  it("allows the tested rollback of a regression", () => {
    expect(acceptable(samples.regressed, "rollback")).toMatchObject({ ok: true });
  });
});
