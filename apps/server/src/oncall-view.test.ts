import type { BoardMessage, Incident, IncidentIn, Proposal } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { FAKE_FIX_SUMMARY, FAKE_ROOT_CAUSE, fakeSha } from "./fakes";
import { oncallView } from "./oncall-view";
import { sampleQueued, sampleReady, sampleResolved } from "./samples";
import { loadFixtureAlert } from "./sentry";

const T0 = 1_795_625_962_000;
const alert = loadFixtureAlert();
const ready = sampleReady(alert, T0);
const fix = (ready.stage.fix as { proposal: Proposal }).proposal;
const merged = sampleResolved(alert, { openedAt: T0, mergedAt: T0 + 60_000, resolvedAt: T0 }).stage
  .merged;
const SUSPECT = { sha: fakeSha("suspect"), subject: "Add first-item promotion" };

function board(incidents: Incident[], recent: BoardMessage["recent"] = []): BoardMessage {
  return {
    type: "BOARD",
    serverTime: T0,
    services: ["checkout-api"],
    agents: { running: 0, max: 2 },
    incidents,
    recent,
  };
}

function only(incident: Incident) {
  const [view] = oncallView(board([incident])).incidents;
  if (view === undefined) throw new Error("no incident on the view");
  return view;
}

const withStage = (stage: Incident["stage"]): Incident => ({ ...ready, stage });

describe("the phone page's view", () => {
  it("offers a tested fix with the head an accept names, and its diff by kind of line", () => {
    const view = only(ready);
    expect(view).toMatchObject({
      incidentId: "INC-204",
      title: "[P1] checkout-api · INC-204",
      status: "Needs your decision",
      needsYou: true,
      lines: [alert.title, `Cause: ${FAKE_ROOT_CAUSE}`],
      links: [{ label: "Sentry issue", url: alert.issueUrl }],
      canRevise: true,
      reject: {
        label: "Reject and page the backup",
        effect: "Closes PR #412, pages the backup on-call and marks INC-204 escalated.",
      },
    });
    expect(view.proposals).toHaveLength(1);
    expect(view.proposals[0]).toMatchObject({
      kind: "fix",
      name: "Fix",
      summary: FAKE_FIX_SUMMARY,
      pullRequest: { number: 412, url: "https://github.com/acme/checkout-api/pull/412" },
      tests: "18/18 tests passed",
      files: [
        { path: "src/checkout.ts", additions: 3, deletions: 1 },
        { path: "test/checkout.test.ts", additions: 4, deletions: 0 },
      ],
      omittedLines: 0,
      accept: { ok: true, headSha: fix.pullRequest.headSha, label: "Hold to merge the fix" },
    });
    expect(view.proposals[0]?.diff.slice(0, 5)).toEqual([
      { kind: "file", text: "src/checkout.ts +3 -1" },
      { kind: "hunk", text: "@@ line 82" },
      { kind: "context", text: "   const total = priceCart(cart);" },
      { kind: "removed", text: "-  const first = cart.items[0].price;" },
      { kind: "added", text: "+  if (cart.items.length === 0) {" },
    ]);
  });

  it("shows a revert that is still being prepared, and why it cannot be accepted yet", () => {
    const view = only(
      withStage({ ...ready.stage, revert: { status: "preparing", commit: SUSPECT } }),
    );
    expect(view.proposals.map((proposal) => proposal.kind)).toEqual(["fix", "revert"]);
    expect(view.proposals[1]).toEqual({
      kind: "revert",
      name: "Revert",
      summary: `Revert ${SUSPECT.sha.slice(0, 7)} Add first-item promotion`,
      files: [],
      diff: [],
      omittedLines: 0,
      accept: { ok: false, reason: "Still preparing and testing" },
    });
  });

  it("names the change being made to a fix under revision, and takes no second one", () => {
    const view = only(
      withStage({
        ...ready.stage,
        fix: { status: "revising", proposal: fix, instruction: "Also log a warning" },
      }),
    );
    expect(view.canRevise).toBe(false);
    expect(view.proposals[0]).toMatchObject({
      summary: 'Revising: "Also log a warning"',
      accept: { ok: false, reason: "The fix is being revised" },
    });
  });

  it("refuses a fix whose tests failed, with the count", () => {
    const failing: Proposal = {
      ...fix,
      tests: { kind: "counted", command: "npm test", passed: 17, total: 18 },
    };
    const view = only(withStage({ ...ready.stage, fix: { status: "tested", proposal: failing } }));
    expect(view.proposals[0]).toMatchObject({
      tests: "17/18 tests passed",
      accept: { ok: false, reason: "Not every test passed" },
    });
  });

  it("leaves out a link that is not http(s), so the page never makes a script link", () => {
    const hostile: Proposal = {
      ...fix,
      pullRequest: { ...fix.pullRequest, url: "javascript:alert(1)" },
    };
    const view = only({
      ...ready,
      issues: ready.issues.map((issue) => ({ ...issue, url: "javascript:alert(2)" })),
      stage: { ...ready.stage, fix: { status: "tested", proposal: hostile } },
    });
    expect(view.links).toEqual([]);
    expect(view.proposals[0]?.pullRequest).toEqual({ number: 412 });
  });

  it("shows the server's notice, and counts the other errors the incident covers", () => {
    const [issue] = ready.issues;
    if (issue === undefined) throw new Error("the sample has no issue");
    const view = only({
      ...ready,
      issues: [issue, { ...issue, issueId: "2", url: "https://sentry.example/issues/2/" }],
      stage: { ...ready.stage, notice: "PR changed after tests ran. Review it again." },
    });
    expect(view.notice).toBe("PR changed after tests ran. Review it again.");
    expect(view.lines.slice(0, 2)).toEqual([alert.title, "and 1 more error"]);
    expect(view.links.map((link) => link.label)).toEqual(["Sentry issue 1", "Sentry issue 2"]);
  });

  it("has nothing to decide while the agent waits or diagnoses", () => {
    expect(only(sampleQueued(alert, T0))).toMatchObject({
      status: "Waiting for a free agent",
      needsYou: false,
      proposals: [],
      canRevise: false,
    });
    const steps = [{ id: "trace", label: "Pulled stack trace", status: "done" as const }];
    const view = only(withStage({ phase: "diagnosing", startedAt: T0, steps }));
    expect(view).toMatchObject({ status: "Claude is diagnosing", steps, proposals: [] });
    expect(view.reject).toBeUndefined();
  });

  it("offers only the undo during the undo window, with the server's deadline", () => {
    const accepted = { kind: "fix" as const, before: ready.stage };
    const view = only(withStage({ phase: "undo_window", accepted, undoDeadline: T0 + 3000 }));
    expect(view).toMatchObject({
      status: "Merging PR #412",
      undo: { deadline: T0 + 3000 },
      proposals: [],
    });
    expect(view.reject).toBeUndefined();
    expect(only(withStage({ phase: "merging", accepted }))).toMatchObject({
      status: "Merging PR #412…",
      proposals: [],
    });
    expect(only(withStage({ phase: "merging", accepted })).undo).toBeUndefined();
  });

  it("counts the errors since the merge while the server watches", () => {
    const watching = (eventsSinceMerge: number) =>
      only(withStage({ phase: "watching", merged, watchUntil: T0 + 300_000, eventsSinceMerge }));
    expect(watching(0)).toMatchObject({
      status: "Merged · watching the error rate",
      lines: [alert.title, "Merged the fix, PR #412", "No errors since the merge"],
      watchUntil: T0 + 300_000,
      needsYou: false,
    });
    expect(watching(1).lines.at(-1)).toBe("1 error since the merge");
  });

  it("offers the rollback or keeping the merge when the errors came back", () => {
    const rollback: Proposal = {
      ...fix,
      summary: "Revert PR #412 Guard empty cart",
      pullRequest: { ...fix.pullRequest, number: 414, headSha: fakeSha("rollback head") },
    };
    const regressed: IncidentIn<"regressed"> = {
      ...ready,
      stage: {
        phase: "regressed",
        merged,
        rollback: { status: "tested", proposal: rollback },
        eventsSinceMerge: 12,
      },
    };
    expect(only(regressed)).toMatchObject({
      status: "Errors came back after the merge",
      needsYou: true,
      lines: [alert.title, "12 errors since PR #412 merged"],
      canRevise: false,
      proposals: [
        {
          kind: "rollback",
          name: "Rollback",
          accept: { ok: true, headSha: fakeSha("rollback head"), label: "Hold to roll back" },
        },
      ],
      reject: {
        label: "Keep the merge and page the backup",
        effect:
          "Keeps PR #412 on main, closes rollback PR #414, pages the backup on-call and marks INC-204 escalated.",
      },
    });
    const preparing = only({
      ...regressed,
      stage: { ...regressed.stage, rollback: { status: "preparing" } },
    });
    expect(preparing.proposals[0]).toMatchObject({
      summary: "Revert of PR #412 on main",
      accept: { ok: false, reason: "Still preparing and testing" },
    });
    expect(preparing.reject?.effect).toBe(
      "Keeps PR #412 on main, stops the rollback, pages the backup on-call and marks INC-204 escalated.",
    );
  });

  it("says how each recent incident ended", () => {
    const closed = (incidentId: string, stage: BoardMessage["recent"][number]["stage"]) => ({
      incidentId,
      service: "checkout-api",
      stage,
    });
    const view = oncallView(
      board(
        [],
        [
          closed("INC-4", { phase: "resolved", merged, resolvedAt: T0 }),
          closed("INC-3", { phase: "escalated", reason: "rejected", escalatedAt: T0 }),
          closed("INC-2", { phase: "escalated", reason: "rolled_back", escalatedAt: T0 }),
          closed("INC-1", { phase: "failed", reason: "Agent gave up", failedAt: T0 }),
        ],
      ),
    );
    expect(view).toEqual({
      serverTime: T0,
      services: ["checkout-api"],
      incidents: [],
      recent: [
        {
          incidentId: "INC-4",
          service: "checkout-api",
          outcome: "Resolved · merged the fix, PR #412",
        },
        {
          incidentId: "INC-3",
          service: "checkout-api",
          outcome: "Rejected · the backup on-call was paged",
        },
        {
          incidentId: "INC-2",
          service: "checkout-api",
          outcome: "Rolled back · the backup on-call was paged",
        },
        { incidentId: "INC-1", service: "checkout-api", outcome: "No fix · Agent gave up" },
      ],
    });
  });
});
