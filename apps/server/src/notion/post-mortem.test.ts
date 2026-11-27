import type { IncidentIn } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { sampleFix, sampleQueued } from "../samples";
import { loadFixtureAlert } from "../sentry";
import { plainText as line } from "./blocks";
import { formatDuration, postMortemBlocks } from "./post-mortem";

const OPENED = Date.UTC(2026, 10, 28, 19, 14, 3);
const MERGED = OPENED + 42_000;
const RESOLVED = OPENED + 102_000;
const WATCH_MS = 60_000;
const ROOT_CAUSE = "Null cart.items in v2.14.3";

const queued = sampleQueued(
  { ...loadFixtureAlert(), issueUrl: "https://sentry.io/organizations/acme/issues/6012345678/" },
  OPENED,
);
const fix = sampleFix();

const INCIDENT: IncidentIn<"resolved"> = {
  ...queued,
  errorRateSeries: [2, 42],
  runbook: {
    title: "Null Cart Guard",
    notionPageId: "42366104-aee5-8100-aaaa-000000000004",
    steps: ["Confirm the release", "Check the cart payload", "Guard and return 400"],
    checkedSteps: [0, 2],
  },
  stage: {
    phase: "resolved",
    merged: {
      kind: "fix",
      proposal: { ...fix, pullRequest: { ...fix.pullRequest, status: "MERGED" } },
      mergeSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
      mergedAt: MERGED,
    },
    resolvedAt: RESOLVED,
  },
};

const DETAILS = { mttrMs: RESOLVED - OPENED, watchMs: WATCH_MS, rootCause: ROOT_CAUSE };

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
    expect(postMortemBlocks(INCIDENT, { ...DETAILS, timeZone: "UTC" }).map(line)).toEqual([
      "callout: Resolved in 1 min 42 s. checkout-api raised a P1 Sentry alert. Claude traced it to “Null cart.items in v2.14.3” and proposed a fix in [PR #412](https://github.com/acme/checkout-api/pull/412) (18/18 tests passing), which the on-call engineer approved from Even G2 glasses. No errors came back for 1 min after the merge.",
      "heading_2: Timeline",
      "paragraph: Times are UTC on 28 Nov 2026.",
      "bulleted_list_item: 19:14:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 19:14:45 — fix approved from Even G2 glasses; PR #412 merged.",
      "bulleted_list_item: 19:15:45 — no errors for 1 min after the merge; resolved.",
      "bulleted_list_item: Time to resolve: 1 min 42 s",
      "heading_2: Root cause",
      "paragraph: Null cart.items in v2.14.3",
      "heading_2: Fix",
      "paragraph: Guard empty cart -> return 400",
      "bulleted_list_item: Pull request: [PR #412](https://github.com/acme/checkout-api/pull/412) from branch fix/inc-204-null-cart-guard, merged.",
      "bulleted_list_item: Tests: 18/18 tests passing on the branch.",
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

  it("names the paired glasses that approved the merge", () => {
    const by = { deviceId: "dev_0a1b2c3d4e5f", name: "Rahul's G2" };
    const approved: IncidentIn<"resolved"> = {
      ...INCIDENT,
      stage: { ...INCIDENT.stage, merged: { ...INCIDENT.stage.merged, acceptedBy: by } },
    };
    const lines = postMortemBlocks(approved, { ...DETAILS, timeZone: "UTC" }).map(line);
    expect(lines).toContain(
      "bulleted_list_item: 19:14:45 — fix approved from Rahul's G2; PR #412 merged.",
    );
    expect(lines).toContain(
      "bulleted_list_item: Approved by the on-call engineer from Rahul's G2 (device dev_0a1b2c3d4e5f).",
    );
  });

  it("lists each applied tweak in the timeline and the fix section", () => {
    const merged = INCIDENT.stage.merged;
    const tweaked: IncidentIn<"resolved"> = {
      ...INCIDENT,
      stage: {
        ...INCIDENT.stage,
        merged: {
          ...merged,
          proposal: {
            ...merged.proposal,
            appliedTweaks: [
              {
                instruction: "Also log a warning to Sentry before returning 400",
                via: "voice",
                appliedAt: OPENED + 20_000,
              },
              { instruction: "Return 422 instead", via: "text", appliedAt: OPENED + 30_000 },
            ],
          },
        },
      },
    };
    const lines = postMortemBlocks(tweaked, { ...DETAILS, timeZone: "UTC" }).map(line);
    expect(lines.slice(3, 7)).toEqual([
      "bulleted_list_item: 19:14:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 19:14:23 — on-call engineer asked by voice from Even G2: “Also log a warning to Sentry before returning 400”; Claude updated PR #412.",
      "bulleted_list_item: 19:14:33 — on-call engineer asked in text from Even G2: “Return 422 instead”; Claude updated PR #412.",
      "bulleted_list_item: 19:14:45 — fix approved from Even G2 glasses; PR #412 merged.",
    ]);
    expect(lines.slice(12, 15)).toEqual([
      "paragraph: Guard empty cart -> return 400",
      "bulleted_list_item: Revised after the on-call engineer asked by voice from Even G2: “Also log a warning to Sentry before returning 400”.",
      "bulleted_list_item: Revised after the on-call engineer asked in text from Even G2: “Return 422 instead”.",
    ]);
  });

  it("adds the first-seen time to the summary and timeline when it precedes the alert", () => {
    const lines = postMortemBlocks(INCIDENT, {
      ...DETAILS,
      firstSeenAt: OPENED - 21_000,
      timeZone: "Asia/Kolkata",
    }).map(line);
    expect(lines.slice(0, 8)).toEqual([
      "callout: Resolved in 1 min 42 s from the alert, 2 min 3 s after Sentry first saw the error. checkout-api raised a P1 Sentry alert. Claude traced it to “Null cart.items in v2.14.3” and proposed a fix in [PR #412](https://github.com/acme/checkout-api/pull/412) (18/18 tests passing), which the on-call engineer approved from Even G2 glasses. No errors came back for 1 min after the merge.",
      "heading_2: Timeline",
      "paragraph: Times are GMT+5:30 on 29 Nov 2026.",
      "bulleted_list_item: 00:43:42 — Sentry first saw the error on checkout-api.",
      "bulleted_list_item: 00:44:03 — Sentry alert on checkout-api opened INC-204 ([issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
      "bulleted_list_item: 00:44:45 — fix approved from Even G2 glasses; PR #412 merged.",
      "bulleted_list_item: 00:45:45 — no errors for 1 min after the merge; resolved.",
      "bulleted_list_item: Time to resolve: 1 min 42 s from the alert, 2 min 3 s from the first error",
    ]);
  });

  it("dates a timeline time that falls on another day than the opening", () => {
    const lines = postMortemBlocks(INCIDENT, {
      ...DETAILS,
      firstSeenAt: OPENED - 20 * 3_600_000,
      timeZone: "UTC",
    }).map(line);
    expect(lines[3]).toBe(
      "bulleted_list_item: 27 Nov 2026 23:14:03 — Sentry first saw the error on checkout-api.",
    );
  });

  it("ignores a first-seen time that is not before the alert", () => {
    const lines = postMortemBlocks(INCIDENT, {
      ...DETAILS,
      firstSeenAt: OPENED + 1000,
      timeZone: "UTC",
    }).map(line);
    expect(lines[6]).toBe("bulleted_list_item: Time to resolve: 1 min 42 s");
  });

  it("names a fake runbook in bold and asks for a runbook when none matched", () => {
    const withFakeRunbook: IncidentIn<"resolved"> = {
      ...INCIDENT,
      runbook: {
        title: "Null Cart Guard",
        notionPageId: "fake-runbook-4",
        steps: ["Confirm the release"],
        checkedSteps: [0],
      },
    };
    const lines = postMortemBlocks(withFakeRunbook, DETAILS).map(line);
    expect(lines).toContain(
      "paragraph: Matched Null Cart Guard. Steps the on-call engineer checked off on the lens during the incident are ticked.",
    );
    expect(lines.at(-1)).toBe(
      "[ ] Add a Sentry alert rule on checkout-api for this error signature ([Sentry issue](https://sentry.io/organizations/acme/issues/6012345678/)).",
    );

    const { runbook: _, ...withoutRunbook } = INCIDENT;
    const noRunbook = postMortemBlocks(withoutRunbook, DETAILS).map(line);
    expect(noRunbook).toContain("paragraph: No runbook matched this failure.");
    expect(noRunbook.at(-1)).toBe("[ ] Write a runbook for this failure; none matched it.");
  });
});
