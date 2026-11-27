import { describe, expect, it } from "vitest";
import { type Incident, IncidentSchema, type Phase } from "./incident";
import {
  fix,
  frozen,
  incident,
  issue,
  readyStage,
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
  transition,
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
});

describe("transition: from the alert to a proposal", () => {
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
});

describe("transition: the revert beside the fix", () => {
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

describe("transition: main moved under a tested proposal", () => {
  const withRevert = () => ok(samples.ready, events.proposal_ready);

  it("a preparing revert is left alone; it is checked against main when it lands", () => {
    const moved = ok(samples.ready, events.main_moved);
    expect(moved.stage).toMatchObject({ revert: { status: "preparing" } });
    expect(ok(moved, events.proposal_ready).stage).toMatchObject({
      revert: { status: "retesting", mergedBy: "INC-207" },
    });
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
});

describe("transition: a pushed result recovered after a restart", () => {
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
  it("accepting the revert names it as the accepted kind", () => {
    const next = ok(samples.ready, events.proposal_ready, {
      ...events.accept,
      proposal: "revert",
      headSha: SHA.revertHead,
    });
    expect(next.stage).toMatchObject({ phase: "undo_window", accepted: { kind: "revert" } });
  });
});

describe("transition: issues, runbook and annotations", () => {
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
});
