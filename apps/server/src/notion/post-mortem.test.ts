import type { IncidentIn } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { plainText as line } from "./blocks";
import { formatDuration, postMortemBlocks } from "./post-mortem";

const OPENED = Date.UTC(2026, 10, 28, 19, 14, 3);
const RESOLVED = OPENED + 102_000;

const INCIDENT: IncidentIn<"resolved"> = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1",
  sentryIssueUrl: "https://sentry.io/organizations/acme/issues/6012345678/",
  errorRateSeries: [2, 42],
  openedAt: OPENED,
  phase: "resolved",
  resolvedAt: RESOLVED,
  diagnosis: {
    rootCauseOneLiner: "Null cart.items in v2.14.3",
    proposedFixOneLiner: "Guard empty cart -> return 400",
    pullRequest: {
      number: 412,
      url: "https://github.com/acme/checkout-api/pull/412",
      branch: "fix/inc-204-null-cart-guard",
      testsPassed: 18,
      testsTotal: 18,
      status: "MERGED",
      headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
    },
    matchedRunbook: {
      title: "Null Cart Guard",
      notionPageId: "42366104-aee5-8100-aaaa-000000000004",
      steps: ["Confirm the release", "Check the cart payload", "Guard and return 400"],
      checkedSteps: [0, 2],
    },
  },
};

describe("formatDuration", () => {
  it.each([
    [42_000, "42 s"],
    [102_000, "1 min 42 s"],
    [120_000, "2 min"],
    [3_900_000, "1 h 5 min"],
    [7_200_000, "2 h"],
  ])("formats %i ms as %s", (ms, words) => {
    expect(formatDuration(ms)).toBe(words);
  });
});

describe("postMortemBlocks", () => {
  it("writes the summary, timeline, fix, runbook checklist and follow-ups", () => {
    expect(
      postMortemBlocks(INCIDENT, { mttrMs: RESOLVED - OPENED, timeZone: "UTC" }).map(line),
    ).toEqual([
      "callout: Resolved in 1 min 42 s. checkout-api raised a P1 Sentry alert. Claude traced it to “Null cart.items in v2.14.3” and proposed a fix in [PR #412](https://github.com/acme/checkout-api/pull/412) (18/18 tests passing), which the on-call engineer approved from Even G2 glasses.",
      "heading_2: Timeline",
      "paragraph: Times are UTC on 28 Nov 2026.",
      "bulleted_list_item: 19:14:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 19:15:45 — fix approved from Even G2 glasses; PR #412 merged.",
      "bulleted_list_item: Time to resolve: 1 min 42 s",
      "heading_2: Root cause",
      "paragraph: Null cart.items in v2.14.3",
      "heading_2: Fix",
      "paragraph: Guard empty cart -> return 400",
      "bulleted_list_item: Pull request: [PR #412](https://github.com/acme/checkout-api/pull/412) from branch fix/inc-204-null-cart-guard, merged.",
      "bulleted_list_item: Tests: 18/18 passing on the fix branch.",
      "bulleted_list_item: Approved by the on-call engineer from Even G2 glasses.",
      "heading_2: Runbook",
      "paragraph: Matched @page(42366104-aee5-8100-aaaa-000000000004). Steps the on-call engineer checked off on the lens during the incident are ticked.",
      "[x] Confirm the release",
      "[ ] Check the cart payload",
      "[x] Guard and return 400",
      "heading_2: Follow-ups",
      "[ ] Keep the regression test from [PR #412](https://github.com/acme/checkout-api/pull/412) in the required CI checks for checkout-api.",
      "[ ] Review the release that introduced the fault (“Null cart.items in v2.14.3”) and why review and tests did not catch it.",
      "[ ] Add a Sentry alert rule on checkout-api for this error signature ([Sentry issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "[ ] Update the Null Cart Guard runbook: step 2 was not checked off during this incident.",
    ]);
  });

  it("lists each applied tweak in the timeline and the fix section", () => {
    const tweaked: IncidentIn<"resolved"> = {
      ...INCIDENT,
      appliedTweaks: [
        {
          instruction: "Also log a warning to Sentry before returning 400",
          via: "voice",
          appliedAt: OPENED + 40_000,
        },
        { instruction: "Return 422 instead", via: "text", appliedAt: OPENED + 70_000 },
      ],
    };
    const lines = postMortemBlocks(tweaked, { mttrMs: RESOLVED - OPENED, timeZone: "UTC" }).map(
      line,
    );
    expect(lines.slice(3, 7)).toEqual([
      "bulleted_list_item: 19:14:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 19:14:43 — on-call engineer asked by voice from Even G2: “Also log a warning to Sentry before returning 400”; Claude updated PR #412.",
      "bulleted_list_item: 19:15:13 — on-call engineer asked in text from Even G2: “Return 422 instead”; Claude updated PR #412.",
      "bulleted_list_item: 19:15:45 — fix approved from Even G2 glasses; PR #412 merged.",
    ]);
    expect(lines.slice(11, 14)).toEqual([
      "paragraph: Guard empty cart -> return 400",
      "bulleted_list_item: Revised after the on-call engineer asked by voice from Even G2: “Also log a warning to Sentry before returning 400”.",
      "bulleted_list_item: Revised after the on-call engineer asked in text from Even G2: “Return 422 instead”.",
    ]);
  });

  it("adds the first-seen time to the summary and timeline when it precedes the alert", () => {
    const lines = postMortemBlocks(INCIDENT, {
      mttrMs: RESOLVED - OPENED,
      firstSeenAt: OPENED - 21_000,
      timeZone: "Asia/Kolkata",
    }).map(line);
    expect(lines.slice(0, 7)).toEqual([
      "callout: Resolved in 1 min 42 s from the alert, 2 min 3 s after Sentry first saw the error. checkout-api raised a P1 Sentry alert. Claude traced it to “Null cart.items in v2.14.3” and proposed a fix in [PR #412](https://github.com/acme/checkout-api/pull/412) (18/18 tests passing), which the on-call engineer approved from Even G2 glasses.",
      "heading_2: Timeline",
      "paragraph: Times are GMT+5:30 on 29 Nov 2026.",
      "bulleted_list_item: 00:43:42 — Sentry first saw the error on checkout-api.",
      "bulleted_list_item: 00:44:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 00:45:45 — fix approved from Even G2 glasses; PR #412 merged.",
      "bulleted_list_item: Time to resolve: 1 min 42 s from the alert, 2 min 3 s from the first error",
    ]);
  });

  it("dates a timeline time that falls on another day than the opening", () => {
    const lines = postMortemBlocks(INCIDENT, {
      mttrMs: RESOLVED - OPENED,
      firstSeenAt: OPENED - 20 * 3_600_000,
      timeZone: "UTC",
    }).map(line);
    expect(lines[3]).toBe(
      "bulleted_list_item: 27 Nov 2026 23:14:03 — Sentry first saw the error on checkout-api.",
    );
  });

  it("ignores a first-seen time that is not before the alert", () => {
    const lines = postMortemBlocks(INCIDENT, {
      mttrMs: RESOLVED - OPENED,
      firstSeenAt: OPENED + 1000,
      timeZone: "UTC",
    }).map(line);
    expect(lines[5]).toBe("bulleted_list_item: Time to resolve: 1 min 42 s");
  });

  it("names a fake runbook in bold and asks for a runbook when none matched", () => {
    const withFakeRunbook: IncidentIn<"resolved"> = {
      ...INCIDENT,
      diagnosis: {
        ...INCIDENT.diagnosis,
        matchedRunbook: {
          title: "Null Cart Guard",
          notionPageId: "fake-runbook-4",
          steps: ["Confirm the release"],
          checkedSteps: [0],
        },
      },
    };
    const lines = postMortemBlocks(withFakeRunbook, { mttrMs: 102_000 }).map(line);
    expect(lines).toContain(
      "paragraph: Matched Null Cart Guard. Steps the on-call engineer checked off on the lens during the incident are ticked.",
    );
    expect(lines.at(-1)).toBe(
      "[ ] Add a Sentry alert rule on checkout-api for this error signature ([Sentry issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
    );

    const { matchedRunbook: _, ...withoutRunbook } = INCIDENT.diagnosis;
    const noRunbook = postMortemBlocks(
      { ...INCIDENT, diagnosis: withoutRunbook },
      { mttrMs: 102_000 },
    ).map(line);
    expect(noRunbook).toContain("paragraph: No runbook matched this failure.");
    expect(noRunbook.at(-1)).toBe("[ ] Write a runbook for this failure; none matched it.");
  });
});
