import { describe, expect, it } from "vitest";
import { alertDifferences, alertWorkflow } from "./sentry-alert";

// The alert as GET organizations/{org}/workflows/{id}/ returns it, trimmed to the compared fields.
const STORED = {
  id: "7000001",
  name: "OnCall HUD: page the agent",
  enabled: true,
  detectorIds: ["11067960"],
  config: { frequency: 0 },
  triggers: {
    id: "1",
    logicType: "any-short",
    conditions: [
      { id: "2", type: "regression_event", comparison: true, conditionResult: true },
      { id: "3", type: "first_seen_event", comparison: true, conditionResult: true },
    ],
    actions: [],
  },
  actionFilters: [
    {
      id: "4",
      logicType: "all",
      conditions: [],
      actions: [
        {
          id: "5",
          type: "webhook",
          integrationId: null,
          data: {},
          config: { targetType: null, targetIdentifier: "oncall-hud-0089d2", targetDisplay: null },
          status: "active",
        },
      ],
    },
  ],
};

describe("alertDifferences", () => {
  it("finds nothing to change in the stored alert", () => {
    expect(alertDifferences(STORED, alertWorkflow("11067960", "oncall-hud-0089d2"))).toEqual([]);
  });

  it("names every part that differs", () => {
    const stale = {
      ...STORED,
      enabled: false,
      config: { frequency: 30 },
      triggers: { ...STORED.triggers, conditions: [{ type: "first_seen_event" }] },
      actionFilters: [{ actions: [{ type: "email", config: { targetIdentifier: null } }] }],
    };
    expect(alertDifferences(stale, alertWorkflow("11067959", "oncall-hud-0089d2"))).toEqual([
      "enabled",
      "detectors",
      "frequency",
      "triggers",
      "actions",
    ]);
  });
});
