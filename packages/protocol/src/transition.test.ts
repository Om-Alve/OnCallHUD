import { describe, expect, it } from "vitest";
import type { Diagnosis, Incident, IncidentIn, Phase } from "./incident";
import type { IncidentEventOf, IncidentEventType } from "./transition";
import { transition } from "./transition";

const common = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1",
  sentryIssueUrl: "https://sentry.io/organizations/acme/issues/1",
  errorRateSeries: [0, 0, 3, 18, 42],
  openedAt: 1_764_000_000_000,
} satisfies Omit<IncidentIn<"failed">, "phase" | "reason">;

const diagnosis: Diagnosis = {
  rootCauseOneLiner: "Null cart.items in v2.14.3",
  proposedFixOneLiner: "Guard empty cart -> return 400",
  pullRequest: {
    number: 412,
    url: "https://github.com/acme/checkout-api/pull/412",
    branch: "fix/null-cart",
    testsPassed: 18,
    testsTotal: 18,
    status: "DRAFT",
    headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
  },
  matchedRunbook: {
    title: "Null Cart Guard",
    notionPageId: "runbook-4",
    steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
    checkedSteps: [2],
  },
};

const tweakedDiagnosis: Diagnosis = {
  rootCauseOneLiner: "Null cart.items in v2.14.3",
  proposedFixOneLiner: "Warn to Sentry, then return 400",
  pullRequest: {
    number: 412,
    url: "https://github.com/acme/checkout-api/pull/412",
    branch: "fix/null-cart",
    testsPassed: 19,
    testsTotal: 19,
    status: "DRAFT",
    headSha: "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0",
  },
};

const samples: { [P in Phase]: IncidentIn<P> } = {
  triaging: {
    ...common,
    phase: "triaging",
    steps: [{ id: "trace", label: "Pulled stack trace", status: "running" }],
  },
  ready: { ...common, phase: "ready", diagnosis, notice: "Merge failed: branch protected" },
  tweaking: {
    ...common,
    phase: "tweaking",
    diagnosis,
    instruction: "Also log a warning",
    via: "voice",
  },
  undo_window: { ...common, phase: "undo_window", diagnosis, undoDeadline: 1_764_000_060_000 },
  executing: { ...common, phase: "executing", diagnosis },
  resolved: { ...common, phase: "resolved", diagnosis, resolvedAt: 1_764_000_090_000 },
  escalated: { ...common, phase: "escalated", diagnosis, escalatedAt: 1_764_000_090_000 },
  failed: { ...common, phase: "failed", reason: "Agent could not reproduce" },
};

const events: { [T in IncidentEventType]: IncidentEventOf<T> } = {
  progress: { type: "progress", step: { id: "fix", label: "Drafting fix", status: "running" } },
  diagnosed: { type: "diagnosed", diagnosis: tweakedDiagnosis },
  agent_failed: { type: "agent_failed", reason: "No stack trace" },
  tweak_requested: { type: "tweak_requested", instruction: "Also log a warning", via: "voice" },
  tweak_applied: { type: "tweak_applied", diagnosis: tweakedDiagnosis, at: 1_764_000_040_000 },
  tweak_failed: { type: "tweak_failed", reason: "Tests failed after tweak" },
  accept: { type: "accept", at: 1_764_000_050_000 },
  undo: { type: "undo" },
  undo_window_elapsed: { type: "undo_window_elapsed" },
  executed: { type: "executed", at: 1_764_000_070_000, pullRequestStatus: "MERGED" },
  execute_failed: { type: "execute_failed", reason: "Merge failed: checks pending" },
  reject: { type: "reject", at: 1_764_000_080_000 },
  runbook_step_checked: { type: "runbook_step_checked", stepIndex: 0, checked: true },
  annotated: {
    type: "annotated",
    errorRateSeries: [2, 9, 42],
    notionIncidentPageId: "notion-inc-204",
  },
};

const legal: Record<Phase, IncidentEventType[]> = {
  triaging: ["progress", "diagnosed", "agent_failed", "annotated"],
  ready: ["tweak_requested", "accept", "reject", "runbook_step_checked", "annotated"],
  tweaking: ["tweak_applied", "tweak_failed", "annotated"],
  undo_window: ["undo", "undo_window_elapsed", "annotated"],
  executing: ["executed", "execute_failed", "annotated"],
  resolved: [],
  escalated: [],
  failed: [],
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function frozen<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T);
}

describe("transition: legal events", () => {
  it("triaging + progress appends a step with a new id", () => {
    expect(transition(frozen(samples.triaging), events.progress)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "triaging",
        steps: [
          { id: "trace", label: "Pulled stack trace", status: "running" },
          { id: "fix", label: "Drafting fix", status: "running" },
        ],
      },
    });
  });

  it("triaging + progress replaces the step with the same id in place", () => {
    const incident = frozen<Incident>({
      ...common,
      phase: "triaging",
      steps: [
        { id: "trace", label: "Pulling stack trace", status: "running" },
        { id: "runbook", label: "Searching runbooks", status: "running" },
      ],
    });
    const result = transition(incident, {
      type: "progress",
      step: { id: "trace", label: "Pulled stack trace (checkout.ts:84)", status: "done" },
    });
    expect(result).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "triaging",
        steps: [
          { id: "trace", label: "Pulled stack trace (checkout.ts:84)", status: "done" },
          { id: "runbook", label: "Searching runbooks", status: "running" },
        ],
      },
    });
  });

  it("triaging + diagnosed moves to ready with the diagnosis", () => {
    expect(transition(frozen(samples.triaging), events.diagnosed)).toEqual({
      ok: true,
      incident: { ...common, phase: "ready", diagnosis: tweakedDiagnosis },
    });
  });

  it("triaging + agent_failed moves to failed with the reason", () => {
    expect(transition(frozen(samples.triaging), events.agent_failed)).toEqual({
      ok: true,
      incident: { ...common, phase: "failed", reason: "No stack trace" },
    });
  });

  it("ready + tweak_requested moves to tweaking and drops the notice", () => {
    expect(transition(frozen(samples.ready), events.tweak_requested)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "tweaking",
        diagnosis,
        instruction: "Also log a warning",
        via: "voice",
      },
    });
  });

  it("tweaking + tweak_applied moves to ready with the revised diagnosis and records the tweak", () => {
    expect(transition(frozen(samples.tweaking), events.tweak_applied)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "ready",
        diagnosis: tweakedDiagnosis,
        appliedTweaks: [
          { instruction: "Also log a warning", via: "voice", appliedAt: 1_764_000_040_000 },
        ],
      },
    });
  });

  it("a second tweak_applied appends to the earlier tweaks", () => {
    const tweaking = frozen<Incident>({
      ...common,
      phase: "tweaking",
      diagnosis: tweakedDiagnosis,
      instruction: "Return 422 instead",
      via: "text",
      appliedTweaks: [{ instruction: "Also log a warning", via: "voice", appliedAt: 1 }],
    });
    const result = transition(tweaking, { type: "tweak_applied", diagnosis, at: 2 });
    expect(
      result.ok && "appliedTweaks" in result.incident && result.incident.appliedTweaks,
    ).toEqual([
      { instruction: "Also log a warning", via: "voice", appliedAt: 1 },
      { instruction: "Return 422 instead", via: "text", appliedAt: 2 },
    ]);
  });

  it("carries the applied tweaks through accept, the undo window and the merge", () => {
    const appliedTweaks = [
      { instruction: "Also log a warning", via: "voice" as const, appliedAt: 1 },
    ];
    let incident: Incident = frozen<Incident>({ ...samples.ready, appliedTweaks });
    for (const event of [events.accept, events.undo_window_elapsed, events.executed]) {
      const result = transition(incident, event);
      if (!result.ok) throw new Error(result.error.event);
      incident = result.incident;
    }
    expect(incident).toEqual({
      ...common,
      phase: "resolved",
      resolvedAt: 1_764_000_070_000,
      diagnosis: { ...diagnosis, pullRequest: { ...diagnosis.pullRequest, status: "MERGED" } },
      appliedTweaks: [{ instruction: "Also log a warning", via: "voice", appliedAt: 1 }],
    });
  });

  it("tweaking + tweak_failed returns to ready with the old diagnosis and a notice", () => {
    expect(transition(frozen(samples.tweaking), events.tweak_failed)).toEqual({
      ok: true,
      incident: { ...common, phase: "ready", diagnosis, notice: "Tests failed after tweak" },
    });
  });

  it("ready + accept opens the undo window 3000 ms after the accept time", () => {
    expect(transition(frozen(samples.ready), events.accept)).toEqual({
      ok: true,
      incident: { ...common, phase: "undo_window", diagnosis, undoDeadline: 1_764_000_053_000 },
    });
  });

  it("undo_window + undo returns to ready without a notice", () => {
    expect(transition(frozen(samples.undo_window), events.undo)).toEqual({
      ok: true,
      incident: { ...common, phase: "ready", diagnosis },
    });
  });

  it("undo_window + undo_window_elapsed moves to executing", () => {
    expect(transition(frozen(samples.undo_window), events.undo_window_elapsed)).toEqual({
      ok: true,
      incident: { ...common, phase: "executing", diagnosis },
    });
  });

  it("executing + executed resolves and records the pull request status", () => {
    expect(transition(frozen(samples.executing), events.executed)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "resolved",
        resolvedAt: 1_764_000_070_000,
        diagnosis: {
          rootCauseOneLiner: "Null cart.items in v2.14.3",
          proposedFixOneLiner: "Guard empty cart -> return 400",
          pullRequest: {
            number: 412,
            url: "https://github.com/acme/checkout-api/pull/412",
            branch: "fix/null-cart",
            testsPassed: 18,
            testsTotal: 18,
            status: "MERGED",
            headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
          },
          matchedRunbook: {
            title: "Null Cart Guard",
            notionPageId: "runbook-4",
            steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
            checkedSteps: [2],
          },
        },
      },
    });
  });

  it("executing + execute_failed returns to ready with the reason as notice", () => {
    expect(transition(frozen(samples.executing), events.execute_failed)).toEqual({
      ok: true,
      incident: { ...common, phase: "ready", diagnosis, notice: "Merge failed: checks pending" },
    });
  });

  it("ready + reject escalates and closes the pull request", () => {
    expect(transition(frozen(samples.ready), events.reject)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "escalated",
        escalatedAt: 1_764_000_080_000,
        diagnosis: {
          rootCauseOneLiner: "Null cart.items in v2.14.3",
          proposedFixOneLiner: "Guard empty cart -> return 400",
          pullRequest: {
            number: 412,
            url: "https://github.com/acme/checkout-api/pull/412",
            branch: "fix/null-cart",
            testsPassed: 18,
            testsTotal: 18,
            status: "CLOSED",
            headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
          },
          matchedRunbook: {
            title: "Null Cart Guard",
            notionPageId: "runbook-4",
            steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
            checkedSteps: [2],
          },
        },
      },
    });
  });

  it("ready + runbook_step_checked adds the step index in order and keeps the notice", () => {
    expect(transition(frozen(samples.ready), events.runbook_step_checked)).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "ready",
        notice: "Merge failed: branch protected",
        diagnosis: {
          ...diagnosis,
          matchedRunbook: {
            title: "Null Cart Guard",
            notionPageId: "runbook-4",
            steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
            checkedSteps: [0, 2],
          },
        },
      },
    });
  });

  it("ready + runbook_step_checked with checked false removes the step index", () => {
    const result = transition(frozen(samples.ready), {
      type: "runbook_step_checked",
      stepIndex: 2,
      checked: false,
    });
    expect(result).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "ready",
        notice: "Merge failed: branch protected",
        diagnosis: {
          ...diagnosis,
          matchedRunbook: {
            title: "Null Cart Guard",
            notionPageId: "runbook-4",
            steps: ["Check last deploy", "Guard empty cart", "Verify error rate"],
            checkedSteps: [],
          },
        },
      },
    });
  });

  it("ready + runbook_step_checked on an already checked step keeps one entry", () => {
    const result = transition(frozen(samples.ready), {
      type: "runbook_step_checked",
      stepIndex: 2,
      checked: true,
    });
    expect(result.ok && result.incident).toEqual(samples.ready);
  });
});

describe("transition: annotated", () => {
  it.each(["triaging", "ready", "tweaking", "undo_window", "executing"] as const)(
    "%s + annotated sets the series and log page and keeps the phase and its data",
    (phase) => {
      expect(transition(frozen(samples[phase]), events.annotated)).toEqual({
        ok: true,
        incident: {
          ...samples[phase],
          errorRateSeries: [2, 9, 42],
          notionIncidentPageId: "notion-inc-204",
        },
      });
    },
  );

  it("annotated with only a log page keeps the existing error series", () => {
    const result = transition(frozen(samples.undo_window), {
      type: "annotated",
      notionIncidentPageId: "notion-inc-204",
    });
    expect(result).toEqual({
      ok: true,
      incident: {
        ...common,
        phase: "undo_window",
        diagnosis,
        undoDeadline: 1_764_000_060_000,
        errorRateSeries: [0, 0, 3, 18, 42],
        notionIncidentPageId: "notion-inc-204",
      },
    });
  });
});

describe("transition: illegal events", () => {
  const illegalPairs = (Object.keys(samples) as Phase[]).flatMap((phase) =>
    (Object.keys(events) as IncidentEventType[])
      .filter((type) => !legal[phase].includes(type))
      .map((type) => [phase, type] as const),
  );

  it("covers every phase and event pair outside the legal list", () => {
    expect(illegalPairs).toHaveLength(8 * 14 - 18);
  });

  it.each(illegalPairs)("%s rejects %s and leaves the incident unchanged", (phase, type) => {
    const incident = frozen<Incident>(samples[phase]);
    const before = JSON.stringify(incident);
    expect(transition(incident, events[type])).toEqual({
      ok: false,
      error: { code: "illegal_transition", phase, event: type },
    });
    expect(JSON.stringify(incident)).toBe(before);
  });

  it.each([
    ["no matched runbook", { ...common, phase: "ready", diagnosis: tweakedDiagnosis }, 0],
    ["an index past the last step", samples.ready, 3],
    ["a negative index", samples.ready, -1],
  ] satisfies [string, Incident, number][])(
    "ready rejects runbook_step_checked with %s",
    (_label, input, stepIndex) => {
      const incident = frozen(input);
      const before = JSON.stringify(incident);
      expect(
        transition(incident, { type: "runbook_step_checked", stepIndex, checked: true }),
      ).toEqual({
        ok: false,
        error: { code: "illegal_transition", phase: "ready", event: "runbook_step_checked" },
      });
      expect(JSON.stringify(incident)).toBe(before);
    },
  );
});

describe("incident type", () => {
  it("does not allow a triaging incident to carry a diagnosis", () => {
    const incident: Incident = {
      ...common,
      phase: "triaging",
      steps: [],
      // @ts-expect-error a triaging incident has no diagnosis
      diagnosis,
    };
    expect(incident.phase).toBe("triaging");
  });
});
