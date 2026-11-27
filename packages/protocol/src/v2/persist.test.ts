import { describe, expect, it } from "vitest";
import { alertsToKeep, type PersistedState, parsePersistedState } from "./persist";
import { alert, samples, secondIssue } from "./test-fixtures";

const state: PersistedState = {
  version: 2,
  nextIncidentNumber: 219,
  incidents: [samples.ready, samples.watching],
  alerts: [alert],
  recent: [{ incidentId: "INC-203", service: "checkout-api", outcome: "resolved", closedAt: 1 }],
};

describe("parsePersistedState", () => {
  it("reads a version 2 file back exactly", () => {
    expect(parsePersistedState(JSON.parse(JSON.stringify(state)))).toEqual({ ok: true, state });
  });

  it("keeps the counter of a version 1 file and starts with no incidents", () => {
    expect(parsePersistedState({ nextIncidentNumber: 212 })).toEqual({
      ok: true,
      state: { version: 2, nextIncidentNumber: 212, incidents: [], alerts: [], recent: [] },
    });
  });

  it("refuses a closed incident among the open ones", () => {
    const result = parsePersistedState({ ...state, incidents: [samples.resolved] });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain("INC-204 is closed");
  });

  it("refuses an incident whose primary issue has no stored alert", () => {
    const result = parsePersistedState({ ...state, alerts: [] });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain("no stored alert for issue 7867363950");
  });

  it("refuses anything else", () => {
    expect(parsePersistedState({ version: 3 })).toMatchObject({ ok: false });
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
