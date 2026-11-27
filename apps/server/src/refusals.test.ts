import type { ClientMessage, Incident } from "@oncall-hud/protocol/v2";
import { describe, expect, it } from "vitest";
import { FAKE_MAIN_SHA, FAKE_SUSPECT } from "./fakes";
import { NOT_ACTIVE, refusal } from "./refusals";
import { sampleFix, sampleMerged, sampleQueued, sampleReady } from "./samples";
import { loadFixtureAlert } from "./sentry";

const alert = loadFixtureAlert();
const queued = sampleQueued(alert, 0);
const ready = sampleReady(alert, 0);

const stages: Record<string, Incident> = {
  queued,
  diagnosing: { ...queued, stage: { phase: "diagnosing", startedAt: 0, steps: [] } },
  ready,
  revising: {
    ...ready,
    stage: {
      ...ready.stage,
      fix: { status: "revising", proposal: sampleFix(), instruction: "Log it" },
    },
  },
  retesting: {
    ...ready,
    main: { sha: FAKE_MAIN_SHA, mergedBy: "INC-207" },
    stage: {
      ...ready.stage,
      fix: { status: "retesting", proposal: sampleFix(), mergedBy: "INC-207" },
    },
  },
  revertOnly: {
    ...ready,
    stage: {
      phase: "ready",
      rootCause: "x",
      revert: { status: "preparing", commit: FAKE_SUSPECT },
    },
  },
  undo_window: {
    ...ready,
    stage: {
      phase: "undo_window",
      accepted: { kind: "fix", before: ready.stage },
      undoDeadline: 3000,
    },
  },
  merging: {
    ...ready,
    stage: { phase: "merging", accepted: { kind: "fix", before: ready.stage } },
  },
  regressed: {
    ...ready,
    stage: {
      phase: "regressed",
      merged: sampleMerged(0),
      rollback: { status: "preparing" },
      eventsSinceMerge: 2,
    },
  },
  resolved: { ...ready, stage: { phase: "resolved", merged: sampleMerged(0), resolvedAt: 1 } },
};

const id = "INC-204";
const commands: Record<string, ClientMessage> = {
  ACCEPT_FIX: { type: "ACCEPT", incidentId: id, proposal: "fix", headSha: "a".repeat(40) },
  ACCEPT_ROLLBACK: {
    type: "ACCEPT",
    incidentId: id,
    proposal: "rollback",
    headSha: "a".repeat(40),
  },
  REJECT: { type: "REJECT", incidentId: id },
  UNDO_ACCEPT: { type: "UNDO_ACCEPT", incidentId: id },
  TWEAK_TEXT: { type: "TWEAK_TEXT", incidentId: id, instruction: "Log it" },
  RUNBOOK_STEP_CHECK: { type: "RUNBOOK_STEP_CHECK", incidentId: id, stepIndex: 9, checked: true },
};

describe("refusal", () => {
  it.each([
    ["ACCEPT_FIX", "diagnosing", "Nothing to accept yet"],
    ["ACCEPT_FIX", "revising", "The fix is being revised"],
    ["ACCEPT_FIX", "retesting", "Re-testing: INC-207 merged first"],
    ["ACCEPT_FIX", "merging", "Already accepted"],
    ["ACCEPT_ROLLBACK", "regressed", "Still preparing and testing"],
    ["REJECT", "queued", "Waiting for a free agent. Nothing to act on yet."],
    ["REJECT", "diagnosing", "Claude is still diagnosing. Wait for the fix card."],
    ["TWEAK_TEXT", "revising", "Claude is still revising the fix. Wait for the new card."],
    ["TWEAK_TEXT", "retesting", "The fix is re-testing. Wait for it."],
    ["TWEAK_TEXT", "revertOnly", "There is no fix to revise. A revert is not revised."],
    ["TWEAK_TEXT", "regressed", "A rollback is not revised."],
    ["UNDO_ACCEPT", "ready", "Nothing to undo. Nothing was accepted."],
    ["RUNBOOK_STEP_CHECK", "ready", "That runbook step does not exist."],
    ["REJECT", "undo_window", "About to merge. Undo first to reject it."],
    ["TWEAK_TEXT", "undo_window", "About to merge. Undo first to change it."],
    ["UNDO_ACCEPT", "merging", "Too late to undo. Already merging."],
    ["REJECT", "merging", "Merging. Wait for the result."],
    ["REJECT", "resolved", NOT_ACTIVE],
  ])("refuses %s while %s with a sentence the wearer can act on", (command, stage, text) => {
    const message = commands[command];
    const incident = stages[stage];
    if (!message || !incident) throw new Error(`no ${command} or ${stage}`);
    expect(refusal(message, incident)).toBe(text);
  });
});
