// Incidents in a given phase, built from an alert, for the smoke scripts and the tests.
import type { MatchedRunbook } from "@oncall-hud/protocol";
import {
  type AlertFacts,
  groupKey,
  type Incident,
  type IncidentIn,
  type MergedChange,
  type Proposal,
  severityOf,
} from "@oncall-hud/protocol/v2";
import {
  FAKE_FIX_DETAIL,
  FAKE_FIX_SUMMARY,
  FAKE_MAIN_SHA,
  FAKE_ROOT_CAUSE,
  fakeSha,
} from "./fakes";

export function sampleFix(overrides: Partial<Proposal> = {}): Proposal {
  return {
    summary: FAKE_FIX_SUMMARY,
    pullRequest: {
      number: 412,
      url: "https://github.com/acme/checkout-api/pull/412",
      branch: "fix/inc-204-null-cart-guard",
      status: "DRAFT",
      headSha: fakeSha("sample fix head"),
      detail: FAKE_FIX_DETAIL,
    },
    tests: { kind: "counted", command: "npm test", passed: 18, total: 18 },
    testedOn: FAKE_MAIN_SHA,
    ...overrides,
  };
}

export function sampleQueued(
  alert: AlertFacts,
  openedAt: number,
  incidentId = "INC-204",
): IncidentIn<"queued"> {
  return {
    incidentId,
    service: alert.service,
    severity: severityOf(alert.level),
    repository: "acme/checkout-api",
    groupKey: groupKey(alert),
    issues: [
      {
        issueId: alert.issueId,
        title: alert.title,
        culprit: alert.culprit,
        url: alert.issueUrl,
        level: alert.level,
        events: 1,
        firstSeenAt: openedAt,
        lastSeenAt: openedAt,
      },
    ],
    errorRateSeries: [],
    openedAt,
    main: { sha: FAKE_MAIN_SHA },
    stage: { phase: "queued", queuedAt: openedAt },
  };
}

export function sampleReady(alert: AlertFacts, openedAt: number): IncidentIn<"ready"> {
  return {
    ...sampleQueued(alert, openedAt),
    stage: {
      phase: "ready",
      rootCause: FAKE_ROOT_CAUSE,
      fix: { status: "tested", proposal: sampleFix() },
    },
  };
}

export function sampleMerged(mergedAt: number, proposal: Proposal = sampleFix()): MergedChange {
  return {
    kind: "fix",
    proposal: { ...proposal, pullRequest: { ...proposal.pullRequest, status: "MERGED" } },
    mergeSha: fakeSha("sample merge"),
    mergedAt,
  };
}

export function sampleResolved(
  alert: AlertFacts,
  times: { openedAt: number; mergedAt: number; resolvedAt: number },
  options: { runbook?: MatchedRunbook; proposal?: Proposal } = {},
): IncidentIn<"resolved"> {
  return {
    ...sampleQueued(alert, times.openedAt),
    ...(options.runbook ? { runbook: options.runbook } : {}),
    stage: {
      phase: "resolved",
      merged: sampleMerged(times.mergedAt, options.proposal),
      resolvedAt: times.resolvedAt,
    },
  };
}

export function withStage(incident: Incident, stage: Incident["stage"]): Incident {
  return { ...incident, stage };
}
