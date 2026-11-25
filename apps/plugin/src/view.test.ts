import { describe, expect, it } from "vitest";
import {
  escalated,
  executing,
  failed,
  ready,
  readyWithoutRunbook,
  resolved,
  standby,
  triaging,
  tweaking,
  undoWindow,
} from "./test-fixtures";
import { decideScreen, initialView, type View, viewFor } from "./view";

const withRunbookOpen: View = {
  phase: "ready",
  incident: ready,
  nav: { open: "runbook", cursor: "reject", step: 2 },
};
const holding: View = {
  phase: "ready",
  incident: ready,
  nav: { open: "accept", cursor: "accept", hold: { kind: "holding", since: 1000 } },
};

describe("decideScreen", () => {
  it("shows standby before any snapshot and for STANDBY", () => {
    expect(decideScreen(initialView)).toEqual({ id: "standby", standby: null });
    expect(decideScreen(viewFor(initialView, standby))).toEqual({ id: "standby", standby });
  });

  it("gives each phase its screen with fresh navigation", () => {
    const screenOf = (incident: Parameters<typeof viewFor>[1]) =>
      decideScreen(viewFor(initialView, incident));
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: triaging })).toEqual({
      id: "diagnosing",
      incident: triaging,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: ready })).toEqual({
      id: "cockpit",
      incident: ready,
      menu: ["accept", "voice", "reject", "runbook"],
      cursor: "accept",
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: tweaking })).toEqual({
      id: "revising",
      incident: tweaking,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: undoWindow })).toEqual({
      id: "undo",
      incident: undoWindow,
      undoSent: false,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: executing })).toEqual({
      id: "merging",
      incident: executing,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: resolved })).toEqual({
      id: "resolved",
      incident: resolved,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: escalated })).toEqual({
      id: "escalated",
      incident: escalated,
    });
    expect(screenOf({ type: "INCIDENT_UPDATE", serverTime: 0, incident: failed })).toEqual({
      id: "failed",
      incident: failed,
    });
  });

  it("offers ACCEPT, VOICE and REJECT when no runbook matched", () => {
    expect(
      decideScreen(
        viewFor(initialView, {
          type: "INCIDENT_UPDATE",
          serverTime: 0,
          incident: readyWithoutRunbook,
        }),
      ),
    ).toEqual({
      id: "cockpit",
      incident: readyWithoutRunbook,
      menu: ["accept", "voice", "reject"],
      cursor: "accept",
    });
  });

  it("shows the sub-screen the ready navigation has open", () => {
    expect(decideScreen(holding)).toEqual({
      id: "accept_confirm",
      incident: ready,
      hold: { kind: "holding", since: 1000 },
    });
    expect(
      decideScreen({ ...holding, nav: { open: "reject", cursor: "reject", sent: false } }),
    ).toEqual({ id: "reject_confirm", incident: ready, sent: false });
    expect(decideScreen(withRunbookOpen)).toEqual({
      id: "runbook",
      incident: ready,
      runbook: ready.diagnosis.matchedRunbook,
      step: 2,
    });
  });
});

describe("viewFor", () => {
  it("keeps navigation when the same incident stays in the same phase", () => {
    const newer = { ...ready, errorRateSeries: [1, 2, 3] };
    expect(
      viewFor(withRunbookOpen, { type: "INCIDENT_UPDATE", serverTime: 0, incident: newer }),
    ).toEqual({
      phase: "ready",
      incident: newer,
      nav: { open: "runbook", cursor: "reject", step: 2 },
    });
    expect(viewFor(holding, { type: "INCIDENT_UPDATE", serverTime: 0, incident: newer })).toEqual({
      ...holding,
      incident: newer,
    });
  });

  it("drops the ready navigation, hold included, when the phase changes", () => {
    for (const incident of [tweaking, undoWindow, executing, resolved, escalated]) {
      const next = viewFor(holding, { type: "INCIDENT_UPDATE", serverTime: 0, incident });
      expect(next.phase).toBe(incident.phase);
      expect(JSON.stringify(next)).not.toContain("holding");
    }
    expect(viewFor(holding, standby)).toEqual({ phase: "standby", standby });
  });

  it("starts fresh in ready when the phase comes back, not where the wearer left it", () => {
    const away = viewFor(withRunbookOpen, {
      type: "INCIDENT_UPDATE",
      serverTime: 0,
      incident: undoWindow,
    });
    const back = viewFor(away, { type: "INCIDENT_UPDATE", serverTime: 0, incident: ready });
    expect(back).toEqual({
      phase: "ready",
      incident: ready,
      nav: { open: "cockpit", cursor: "accept" },
    });
  });

  it("starts fresh for another incident in the same phase", () => {
    const other = { ...ready, incidentId: "INC-205" };
    expect(viewFor(holding, { type: "INCIDENT_UPDATE", serverTime: 0, incident: other })).toEqual({
      phase: "ready",
      incident: other,
      nav: { open: "cockpit", cursor: "accept" },
    });
  });

  it("closes the runbook and moves the cursor off RUNBOOK when the runbook disappears", () => {
    expect(
      viewFor(
        { ...withRunbookOpen, nav: { open: "runbook", cursor: "runbook", step: 1 } },
        { type: "INCIDENT_UPDATE", serverTime: 0, incident: readyWithoutRunbook },
      ),
    ).toEqual({
      phase: "ready",
      incident: readyWithoutRunbook,
      nav: { open: "cockpit", cursor: "accept" },
    });
  });

  it("keeps an undo that was already sent while the undo window lasts", () => {
    const sent: View = { phase: "undo_window", incident: undoWindow, nav: { undoSent: true } };
    expect(viewFor(sent, { type: "INCIDENT_UPDATE", serverTime: 0, incident: undoWindow })).toEqual(
      sent,
    );
  });
});
