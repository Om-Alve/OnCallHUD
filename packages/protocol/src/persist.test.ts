import { describe, expect, it } from "vitest";
import { alertsToKeep, type PersistedState, parsePersistedState } from "./persist";
import { alert, revisedFix, SHA, samples, secondIssue, stages } from "./test-fixtures";

const state: PersistedState = {
  version: 3,
  nextIncidentNumber: 219,
  incidents: [samples.ready, samples.watching],
  alerts: [alert],
  recent: [{ incidentId: "INC-203", service: "checkout-api", stage: stages.resolved }],
  notes: [
    {
      incidentId: "INC-204",
      rootCause: "Empty cart reaches firstItemPromotion",
      threads: ["1764.5", null],
    },
  ],
  closedIssues: [{ issueId: "7867360001", incidentId: "INC-203" }],
  branches: [
    {
      incidentId: "INC-204",
      kind: "fix",
      branch: revisedFix.pullRequest.branch,
      headSha: SHA.fixRevised,
      proposal: revisedFix,
    },
    {
      incidentId: "INC-203",
      kind: "revert",
      branch: "oncall/revert-3f2a1c9-abc123",
      headSha: SHA.revertHead,
    },
  ],
  owed: [
    {
      kind: "chat",
      incidentId: "INC-203",
      audience: "incidents+status",
      text: "✅ INC-203 resolved",
      threads: ["1764.5"],
    },
    { kind: "post_mortem", incident: samples.resolved, mttrMs: 360_000, watchMs: 300_000 },
    { kind: "needs_human", incident: samples.escalated, reason: "rejected" },
  ],
};

const {
  notes: _notes,
  closedIssues: _closed,
  branches: _branches,
  owed: _owed,
  ...v2
} = {
  ...state,
  version: 2,
};

describe("parsePersistedState", () => {
  it("reads a version 3 file back exactly", () => {
    expect(parsePersistedState(JSON.parse(JSON.stringify(state)))).toEqual({ ok: true, state });
  });

  it("keeps the counter, the open incidents and the recent ones of a version 2 file", () => {
    expect(parsePersistedState(JSON.parse(JSON.stringify(v2)))).toEqual({
      ok: true,
      state: { ...state, notes: [], closedIssues: [], branches: [], owed: [] },
    });
  });

  it("keeps the counter of a version 1 file and starts with no incidents", () => {
    expect(parsePersistedState({ nextIncidentNumber: 212 })).toEqual({
      ok: true,
      state: {
        version: 3,
        nextIncidentNumber: 212,
        incidents: [],
        alerts: [],
        recent: [],
        notes: [],
        closedIssues: [],
        branches: [],
        owed: [],
      },
    });
  });

  it.each([
    ["version 3", state],
    ["version 2", v2],
  ])("refuses a closed incident among the open ones in a %s file", (_name, file) => {
    const result = parsePersistedState({ ...file, incidents: [samples.resolved] });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain("INC-204 is closed");
  });

  it("refuses an incident whose primary issue has no stored alert", () => {
    const result = parsePersistedState({ ...state, alerts: [] });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain("no stored alert for issue 7867363950");
  });

  it("refuses a branch record whose head is not a sha", () => {
    const result = parsePersistedState({
      ...state,
      branches: [{ incidentId: "INC-204", kind: "fix", branch: "b", headSha: "HEAD" }],
    });
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses anything else", () => {
    expect(parsePersistedState({ version: 3 })).toMatchObject({ ok: false });
    expect(parsePersistedState({ version: 4, nextIncidentNumber: 5 })).toMatchObject({ ok: false });
    expect(parsePersistedState(null)).toMatchObject({ ok: false });
  });
});

describe("alertsToKeep", () => {
  it("keeps the alerts behind the issues of open incidents only", () => {
    const stray = { ...alert, issueId: secondIssue.issueId };
    expect(alertsToKeep([alert, stray], [samples.ready])).toEqual([alert]);
    expect(alertsToKeep([alert], [samples.resolved])).toEqual([]);
  });
});
