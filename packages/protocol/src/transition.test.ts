import { describe, expect, it } from "vitest";
import { type Incident, IncidentSchema, type Phase } from "./incident";
import {
  fix,
  frozen,
  incident,
  issue,
  mergedFix,
  readyStage,
  regressedStage,
  revert,
  revisedFix,
  rollback,
  SHA,
  samples,
  secondIssue,
  suspectCommit,
  T0,
} from "./test-fixtures";
import {
  type IncidentEvent,
  type IncidentEventOf,
  type IncidentEventType,
  takes,
  transition,
  UNDO_WINDOW_MS,
} from "./transition";

const events: { [T in IncidentEventType]: IncidentEventOf<T> } = {
  agent_started: { type: "agent_started", at: T0 + 1000 },
  progress: { type: "progress", step: { id: "fix", label: "Drafting fix", status: "running" } },
  diagnosed: { type: "diagnosed", rootCause: "Empty cart reaches firstItemPromotion", fix },
  agent_failed: { type: "agent_failed", reason: "No stack trace", at: T0 + 30_000 },
  proposal_ready: { type: "proposal_ready", proposal: "revert", value: revert, at: T0 + 20_000 },
  proposal_failed: {
    type: "proposal_failed",
    proposal: "revert",
    reason: "conflicts",
    at: T0 + 20_000,
  },
  proposal_recovered: { type: "proposal_recovered", proposal: "fix", value: revisedFix },
  revise_requested: { type: "revise_requested", instruction: "Also warn to Sentry", via: "voice" },
  main_moved: { type: "main_moved", main: { sha: SHA.mainAfter, mergedBy: "INC-207" } },
  accept: { type: "accept", proposal: "fix", headSha: SHA.fixHead, at: T0 + 40_000 },
  undo: { type: "undo" },
  undo_window_elapsed: { type: "undo_window_elapsed" },
  merged: { type: "merged", at: T0 + 60_000, mergeSha: SHA.merge, watchUntil: T0 + 360_000 },
  merge_failed: { type: "merge_failed", reason: "Merge failed: branch protected" },
  reject: { type: "reject", at: T0 + 40_000 },
  watch_progress: { type: "watch_progress", eventsSinceMerge: 2 },
  watch_passed: { type: "watch_passed", at: T0 + 360_000 },
  errors_continued: { type: "errors_continued", at: T0 + 200_000, eventsSinceMerge: 12 },
  issue_seen: { type: "issue_seen", issueId: issue.issueId, events: 9, lastSeenAt: T0 + 90_000 },
  issue_joined: { type: "issue_joined", issue: secondIssue },
  runbook_step_checked: { type: "runbook_step_checked", stepIndex: 0, checked: true },
  annotated: { type: "annotated", errorRateSeries: [1, 2, 3] },
};

const OPEN = [
  "annotated",
  "issue_seen",
  "issue_joined",
  "runbook_step_checked",
  "main_moved",
] as const;

const legal: Record<Phase, IncidentEventType[]> = {
  queued: [...OPEN, "agent_started"],
  diagnosing: [...OPEN, "progress", "diagnosed", "agent_failed"],
  ready: [
    ...OPEN,
    "proposal_ready",
    "proposal_failed",
    "proposal_recovered",
    "revise_requested",
    "accept",
    "reject",
  ],
  undo_window: [...OPEN, "undo", "undo_window_elapsed", "proposal_ready", "proposal_failed"],
  merging: [...OPEN, "merged", "merge_failed", "proposal_ready", "proposal_failed"],
  watching: [...OPEN, "watch_progress", "watch_passed", "errors_continued"],
  regressed: [
    ...OPEN,
    "proposal_ready",
    "proposal_failed",
    "proposal_recovered",
    "accept",
    "reject",
    "watch_progress",
  ],
  resolved: [],
  escalated: [],
  failed: [],
};

function ok(start: Incident, ...steps: IncidentEvent[]): Incident {
  let current = frozen(start);
  for (const event of steps) {
    const result = transition(current, event);
    if (!result.ok) throw new Error(`${event.type} refused: ${JSON.stringify(result.error)}`);
    expect(IncidentSchema.safeParse(result.incident).success).toBe(true);
    current = frozen(result.incident);
  }
  return current;
}

const PHASES = Object.keys(legal) as Phase[];
const EVENT_TYPES = Object.keys(events) as IncidentEventType[];

describe("transition: the table", () => {
  it.each(PHASES)("%s takes exactly its events", (phase) => {
    expect(EVENT_TYPES.filter((type) => takes(phase, type)).sort()).toEqual(
      [...legal[phase]].sort(),
    );
  });

  it.each(
    PHASES.flatMap((phase) =>
      EVENT_TYPES.filter((type) => !legal[phase].includes(type)).map((type) => [phase, type]),
    ),
  )("%s refuses %s and changes nothing", (phase, type) => {
    const before = frozen(samples[phase as Phase]);
    expect(transition(before, events[type as IncidentEventType])).toEqual({
      ok: false,
      error: { code: "illegal_transition", phase, event: type },
    });
  });

  it("every phase sample is a valid incident", () => {
    for (const phase of PHASES)
      expect(IncidentSchema.parse(samples[phase])).toEqual(samples[phase]);
  });
});

describe("transition: from the alert to a proposal", () => {
  it("queued starts diagnosing when an agent starts", () => {
    expect(ok(samples.queued, events.agent_started).stage).toEqual({
      phase: "diagnosing",
      startedAt: T0 + 1000,
      steps: [],
    });
  });

  it("progress replaces the step with the same id and appends a new one", () => {
    const next = ok(
      samples.diagnosing,
      { type: "progress", step: { id: "trace", label: "Read checkout.ts:70", status: "done" } },
      events.progress,
    );
    expect(next.stage).toMatchObject({
      steps: [
        { id: "trace", label: "Read checkout.ts:70", status: "done" },
        { id: "fix", label: "Drafting fix", status: "running" },
      ],
    });
  });

  it("a diagnosis with a fix and a blamed commit offers the fix and prepares the revert", () => {
    const next = ok(samples.diagnosing, { ...events.diagnosed, suspectCommit });
    expect(next.stage).toEqual({
      phase: "ready",
      rootCause: "Empty cart reaches firstItemPromotion",
      fix: { status: "tested", proposal: fix },
      revert: { status: "preparing", commit: suspectCommit },
    });
  });

  it("a diagnosis with only a blamed commit offers only the revert", () => {
    const { fix: _fix, ...noFix } = events.diagnosed;
    const next = ok(samples.diagnosing, { ...noFix, suspectCommit });
    expect(next.stage).toEqual({
      phase: "ready",
      rootCause: "Empty cart reaches firstItemPromotion",
      revert: { status: "preparing", commit: suspectCommit },
    });
  });

  it("a diagnosis with neither a fix nor a commit is refused", () => {
    const { fix: _fix, ...noFix } = events.diagnosed;
    expect(transition(frozen(samples.diagnosing), noFix)).toMatchObject({ ok: false });
  });

  it("a fix tested on a main that moved during the diagnosis re-tests at once", () => {
    const moved = ok(samples.diagnosing, events.main_moved);
    expect(ok(moved, events.diagnosed).stage).toMatchObject({
      fix: { status: "retesting", proposal: fix, mergedBy: "INC-207" },
    });
  });

  it("agent_failed closes the incident as failed", () => {
    expect(ok(samples.diagnosing, events.agent_failed).stage).toEqual({
      phase: "failed",
      reason: "No stack trace",
      failedAt: T0 + 30_000,
    });
  });
});

describe("transition: the revert beside the fix", () => {
  it("a prepared revert becomes acceptable", () => {
    expect(ok(samples.ready, events.proposal_ready).stage).toMatchObject({
      revert: { status: "tested", commit: suspectCommit, proposal: revert },
    });
  });

  it("a failed revert leaves the fix on offer", () => {
    expect(ok(samples.ready, events.proposal_failed).stage).toMatchObject({
      phase: "ready",
      fix: { status: "tested" },
      revert: { status: "failed", commit: suspectCommit, reason: "conflicts" },
    });
  });

  it("a failed revert with no fix is a dead end: the incident fails", () => {
    const onlyRevert = incident({
      phase: "ready",
      rootCause: readyStage.rootCause,
      revert: { status: "preparing", commit: suspectCommit },
    });
    expect(ok(onlyRevert, events.proposal_failed).stage).toEqual({
      phase: "failed",
      reason: "Revert failed: conflicts",
      failedAt: T0 + 20_000,
    });
  });

  it("a revert that finishes during the fix's undo window is there after an undo", () => {
    const accepted = ok(samples.ready, events.accept, events.proposal_ready);
    expect(accepted.stage.phase).toBe("undo_window");
    expect(ok(accepted, events.undo).stage).toMatchObject({
      phase: "ready",
      revert: { status: "tested", proposal: revert },
    });
  });
});

describe("transition: revising the fix", () => {
  const revising = () => ok(samples.ready, events.revise_requested);

  it("a revision request marks the fix as revising and keeps the old version", () => {
    expect(revising().stage).toMatchObject({
      fix: { status: "revising", proposal: fix, instruction: "Also warn to Sentry", via: "voice" },
    });
  });

  it("a landed revision replaces the fix and records the tweak", () => {
    const next = ok(revising(), {
      type: "proposal_ready",
      proposal: "fix",
      value: revisedFix,
      at: T0 + 30_000,
    });
    expect(next.stage).toMatchObject({
      fix: {
        status: "tested",
        proposal: {
          ...revisedFix,
          appliedTweaks: [
            { instruction: "Also warn to Sentry", via: "voice", appliedAt: T0 + 30_000 },
          ],
        },
      },
    });
  });

  it("a failed revision keeps the old fix acceptable and says why", () => {
    const next = ok(revising(), {
      type: "proposal_failed",
      proposal: "fix",
      reason: "tests failed",
      at: T0 + 30_000,
    });
    expect(next.stage).toMatchObject({
      fix: { status: "tested", proposal: fix },
      notice: "Revision failed: tests failed",
    });
  });

  it("a revision cannot start while one runs", () => {
    expect(transition(revising(), events.revise_requested)).toMatchObject({ ok: false });
  });
});

describe("transition: main moved under a tested proposal", () => {
  const withRevert = () => ok(samples.ready, events.proposal_ready);

  it("every proposal tested on the old main re-tests, naming the merge that moved it", () => {
    const next = ok(withRevert(), events.main_moved);
    expect(next.main).toEqual({ sha: SHA.mainAfter, mergedBy: "INC-207" });
    expect(next.stage).toMatchObject({
      fix: { status: "retesting", proposal: fix, mergedBy: "INC-207" },
      revert: { status: "retesting", commit: suspectCommit, proposal: revert, mergedBy: "INC-207" },
    });
  });

  it("a preparing revert is left alone; it is checked against main when it lands", () => {
    const moved = ok(samples.ready, events.main_moved);
    expect(moved.stage).toMatchObject({ revert: { status: "preparing" } });
    expect(ok(moved, events.proposal_ready).stage).toMatchObject({
      revert: { status: "retesting", mergedBy: "INC-207" },
    });
  });

  it("a passed re-test on the new main makes it acceptable again", () => {
    const retested = { ...fix, testedOn: SHA.mainAfter };
    const next = ok(withRevert(), events.main_moved, {
      type: "proposal_ready",
      proposal: "fix",
      value: retested,
      at: T0 + 70_000,
    });
    expect(next.stage).toMatchObject({ fix: { status: "tested", proposal: retested } });
  });

  it("a failed re-test keeps the PR, refuses accept and still allows a revision", () => {
    const next = ok(withRevert(), events.main_moved, {
      type: "proposal_failed",
      proposal: "fix",
      reason: "conflicts with INC-207",
      at: T0 + 70_000,
    });
    expect(next.stage).toMatchObject({
      fix: { status: "failed", proposal: fix, reason: "conflicts with INC-207" },
    });
    expect(ok(next, events.revise_requested).stage).toMatchObject({ fix: { status: "revising" } });
  });

  it("a main move during the undo window goes back to ready and says why", () => {
    const next = ok(samples.ready, events.accept, events.main_moved);
    expect(next.stage).toMatchObject({
      phase: "ready",
      fix: { status: "retesting", mergedBy: "INC-207" },
      notice: "Main moved before the merge · re-testing",
    });
  });

  it("a main move to the commit the accepted proposal was tested on keeps the accept", () => {
    const next = ok(samples.ready, events.accept, {
      type: "main_moved",
      main: { sha: SHA.mainBefore },
    });
    expect(next.stage.phase).toBe("undo_window");
  });

  it("a main move while merging goes back to ready", () => {
    const next = ok(samples.ready, events.accept, events.undo_window_elapsed, events.main_moved);
    expect(next.stage).toMatchObject({ phase: "ready", fix: { status: "retesting" } });
  });
});

describe("transition: a pushed result recovered after a restart", () => {
  it("puts the recorded version on a tested fix, keeping the notice unless told otherwise", () => {
    const noticed = incident({
      ...readyStage,
      notice: "Restarted before the merge · accept again",
    });
    expect(ok(noticed, events.proposal_recovered).stage).toEqual({
      ...readyStage,
      fix: { status: "tested", proposal: revisedFix },
      notice: "Restarted before the merge · accept again",
    });
    expect(
      ok(noticed, { ...events.proposal_recovered, notice: "Newer tested version on PR #41" }).stage,
    ).toMatchObject({ notice: "Newer tested version on PR #41" });
  });

  it("lands a revision that was in progress", () => {
    const revising = ok(samples.ready, events.revise_requested);
    expect(ok(revising, events.proposal_recovered).stage).toMatchObject({
      fix: { status: "tested", proposal: revisedFix },
    });
  });

  it("re-tests a recovered version tested on a main the incident has moved past", () => {
    const moved = ok(samples.ready, events.main_moved);
    expect(ok(moved, events.proposal_recovered).stage).toMatchObject({
      fix: { status: "retesting", proposal: revisedFix, mergedBy: "INC-207" },
    });
  });

  it("recovers a revert whose re-test failed, and a rollback", () => {
    const retested = { ...revert, pullRequest: { ...revert.pullRequest, headSha: SHA.mainAfter } };
    const failedRevert = incident({
      ...readyStage,
      revert: { status: "failed", commit: suspectCommit, proposal: revert, reason: "conflicts" },
    });
    expect(
      ok(failedRevert, { type: "proposal_recovered", proposal: "revert", value: retested }).stage,
    ).toMatchObject({ revert: { status: "tested", commit: suspectCommit, proposal: retested } });
    const newer = { ...rollback, pullRequest: { ...rollback.pullRequest, headSha: SHA.mainAfter } };
    expect(
      ok(samples.regressed, { type: "proposal_recovered", proposal: "rollback", value: newer })
        .stage,
    ).toMatchObject({ rollback: { status: "tested", proposal: newer } });
  });

  it("refuses a version of another PR, and a slot that has no PR yet", () => {
    const other = { ...revisedFix, pullRequest: { ...revisedFix.pullRequest, number: 77 } };
    expect(
      transition(frozen(samples.ready), { ...events.proposal_recovered, value: other }),
    ).toMatchObject({ ok: false });
    expect(
      transition(frozen(samples.ready), {
        type: "proposal_recovered",
        proposal: "revert",
        value: revert,
      }),
    ).toMatchObject({ ok: false });
  });
});

describe("transition: accept", () => {
  it("accepting the tested fix opens the undo window and records who", () => {
    const by = { deviceId: "g2-7f3a", name: "Rahul's G2" };
    const next = ok(samples.ready, { ...events.accept, by });
    expect(next.stage).toEqual({
      phase: "undo_window",
      accepted: { kind: "fix", before: readyStage },
      undoDeadline: T0 + 40_000 + UNDO_WINDOW_MS,
      by,
    });
  });

  it("an accept for a head the lens no longer shows is refused", () => {
    const result = transition(frozen(samples.ready), { ...events.accept, headSha: SHA.fixRevised });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "not_acceptable",
        phase: "ready",
        event: "accept",
        reason: "The PR changed since the lens showed it",
      },
    });
  });

  it("an accept for a revert still being prepared is refused with the reason", () => {
    const result = transition(frozen(samples.ready), {
      ...events.accept,
      proposal: "revert",
      headSha: SHA.revertHead,
    });
    expect(result).toMatchObject({ ok: false, error: { reason: "Still preparing and testing" } });
  });

  it("an accept for a re-testing fix names the merge that caused it", () => {
    const moved = ok(samples.ready, events.main_moved);
    expect(transition(moved, events.accept)).toMatchObject({
      ok: false,
      error: { code: "not_acceptable", reason: "Re-testing: INC-207 merged first" },
    });
  });

  it("accepting the revert names it as the accepted kind", () => {
    const next = ok(samples.ready, events.proposal_ready, {
      ...events.accept,
      proposal: "revert",
      headSha: SHA.revertHead,
    });
    expect(next.stage).toMatchObject({ phase: "undo_window", accepted: { kind: "revert" } });
  });

  it("undo returns to the stage before the accept, without its old notice", () => {
    const noticed = incident({ ...readyStage, notice: "Merge failed: checks pending" });
    expect(ok(noticed, events.accept, events.undo).stage).toEqual(readyStage);
  });

  it("a refused merge goes back to ready with the reason", () => {
    const next = ok(samples.ready, events.accept, events.undo_window_elapsed, events.merge_failed);
    expect(next.stage).toEqual({ ...readyStage, notice: "Merge failed: branch protected" });
  });

  it("reject escalates and records who", () => {
    const by = { deviceId: "g2-7f3a", name: "Rahul's G2" };
    expect(ok(samples.ready, { ...events.reject, by }).stage).toEqual({
      phase: "escalated",
      reason: "rejected",
      escalatedAt: T0 + 40_000,
      by,
    });
  });
});

describe("transition: merge, watch, resolve or roll back", () => {
  const watching = () => {
    const by = { deviceId: "g2-7f3a", name: "Rahul's G2" };
    return ok(samples.ready, { ...events.accept, by }, events.undo_window_elapsed, events.merged);
  };

  it("a merged fix is watched, carrying the merged PR and who accepted it", () => {
    expect(watching().stage).toEqual({
      phase: "watching",
      merged: { ...mergedFix, acceptedBy: { deviceId: "g2-7f3a", name: "Rahul's G2" } },
      watchUntil: T0 + 360_000,
      eventsSinceMerge: 0,
    });
  });

  it("the watch resolves the incident when errors stopped", () => {
    expect(ok(watching(), events.watch_progress, events.watch_passed).stage).toEqual({
      phase: "resolved",
      merged: { ...mergedFix, acceptedBy: { deviceId: "g2-7f3a", name: "Rahul's G2" } },
      resolvedAt: T0 + 360_000,
    });
  });

  it("errors that continue bring it back with a rollback being prepared", () => {
    expect(ok(watching(), events.errors_continued).stage).toEqual({
      phase: "regressed",
      merged: { ...mergedFix, acceptedBy: { deviceId: "g2-7f3a", name: "Rahul's G2" } },
      rollback: { status: "preparing" },
      eventsSinceMerge: 12,
    });
  });

  it("a prepared rollback becomes acceptable", () => {
    const regressed = ok(watching(), events.errors_continued, {
      type: "proposal_ready",
      proposal: "rollback",
      value: rollback,
      at: T0 + 210_000,
    });
    expect(regressed.stage).toMatchObject({ rollback: { status: "tested", proposal: rollback } });
  });

  it("a merged rollback escalates as rolled back, with both changes", () => {
    const next = ok(
      samples.regressed,
      { type: "accept", proposal: "rollback", headSha: SHA.rollbackHead, at: T0 + 220_000 },
      events.undo_window_elapsed,
      { type: "merged", at: T0 + 225_000, mergeSha: SHA.rollbackMerge, watchUntil: 0 },
    );
    expect(next.stage).toEqual({
      phase: "escalated",
      reason: "rolled_back",
      escalatedAt: T0 + 225_000,
      merged: mergedFix,
      rollback: {
        kind: "rollback",
        proposal: { ...rollback, pullRequest: { ...rollback.pullRequest, status: "MERGED" } },
        mergeSha: SHA.rollbackMerge,
        mergedAt: T0 + 225_000,
      },
    });
  });

  it("an undone rollback returns to the regressed stage", () => {
    const next = ok(
      samples.regressed,
      { type: "accept", proposal: "rollback", headSha: SHA.rollbackHead, at: T0 + 220_000 },
      events.undo,
    );
    expect(next.stage).toEqual(regressedStage);
  });

  it("rejecting the rollback keeps the merge and escalates", () => {
    expect(ok(samples.regressed, events.reject).stage).toEqual({
      phase: "escalated",
      reason: "kept_after_regression",
      escalatedAt: T0 + 40_000,
      merged: mergedFix,
    });
  });

  it("a rollback accept outside a regression is refused", () => {
    expect(
      transition(frozen(samples.ready), {
        type: "accept",
        proposal: "rollback",
        headSha: SHA.rollbackHead,
        at: T0,
      }),
    ).toMatchObject({ ok: false, error: { reason: "Nothing to roll back" } });
  });
});

describe("transition: issues, runbook and annotations", () => {
  it("a repeat of a known issue updates its count and last sighting, never backwards", () => {
    const next = ok(samples.diagnosing, events.issue_seen, {
      type: "issue_seen",
      issueId: issue.issueId,
      events: 3,
      lastSeenAt: T0 + 10,
    });
    expect(next.issues).toEqual([{ ...issue, events: 9, lastSeenAt: T0 + 90_000 }]);
  });

  it("a repeat of an issue the incident does not cover is refused", () => {
    expect(
      transition(frozen(samples.ready), { ...events.issue_seen, issueId: "elsewhere" }),
    ).toMatchObject({ ok: false });
  });

  it("a new issue with the same group key joins and raises the severity", () => {
    const p2 = incident(samples.queued.stage, {
      severity: "P2",
      issues: [{ ...issue, level: "warning" }],
    });
    const next = ok(p2, events.issue_joined);
    expect(next.severity).toBe("P1");
    expect(next.issues.map((i) => i.issueId)).toEqual([issue.issueId, secondIssue.issueId]);
  });

  it("an issue joins only once", () => {
    const joined = ok(samples.watching, events.issue_joined);
    expect(transition(joined, events.issue_joined)).toMatchObject({ ok: false });
  });

  it("runbook steps check and uncheck while the incident is open", () => {
    const runbook = {
      title: "Null Cart Guard",
      notionPageId: "runbook-4",
      steps: ["Check last deploy", "Guard empty cart"],
      checkedSteps: [],
    };
    const next = ok(
      samples.diagnosing,
      { type: "annotated", runbook },
      events.runbook_step_checked,
    );
    expect(next.runbook?.checkedSteps).toEqual([0]);
    expect(transition(next, { ...events.runbook_step_checked, stepIndex: 2 })).toMatchObject({
      ok: false,
    });
  });

  it("annotations update only the fields they carry", () => {
    const next = ok(samples.watching, { type: "annotated", notionIncidentPageId: "notion-1" });
    expect(next).toEqual({ ...samples.watching, notionIncidentPageId: "notion-1" });
  });
});
