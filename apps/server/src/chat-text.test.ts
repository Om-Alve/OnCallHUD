import type { IncidentIn } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HANDLES,
  escalatedText,
  failedText,
  type Handles,
  mergeNote,
  readyText,
  regressedText,
  resolvedText,
  triageText,
  watchingText,
} from "./chat-text";
import { loadConfig } from "./config";
import { FAKE_SUSPECT, fakeSha } from "./fakes";
import { sampleFix, sampleMerged, sampleQueued, sampleReady, sampleResolved } from "./samples";
import { loadFixtureAlert } from "./sentry";

const alert = loadFixtureAlert();
const queued = sampleQueued(alert, 0);
const ready = sampleReady(alert, 0);
const failed: IncidentIn<"failed"> = {
  ...queued,
  stage: { phase: "failed", reason: "No test reproduced", failedAt: 1 },
};
const merged = sampleMerged(1000);
const watching: IncidentIn<"watching"> = {
  ...queued,
  stage: { phase: "watching", merged, watchUntil: 301_000, eventsSinceMerge: 0 },
};
const rollback = {
  ...sampleMerged(2000, sampleFix({ summary: "Revert 4f6c2a1" })),
  kind: "rollback" as const,
};
rollback.proposal.pullRequest = {
  ...rollback.proposal.pullRequest,
  number: 414,
  url: "https://github.com/acme/checkout-api/pull/414",
  headSha: fakeSha("rollback head"),
};

const SLACK_MENTION: Handles = { onCall: "<@U0ONCALL>", backup: "<@U0BACKUP>" };
const ISSUE = "https://none-w04.sentry.io/issues/7867363950/";
const PR = "https://github.com/acme/checkout-api/pull/412";

describe("chat texts", () => {
  it("names the Sentry issue on its own line in the triage post, and says when it waits", () => {
    expect(triageText(queued, alert, false)).toBe(
      `🚨 P1 Detected — Claude agent triaging... INC-204 · checkout-api: ${alert.title}\n${ISSUE}`,
    );
    expect(triageText(queued, alert, true)).toBe(
      `🚨 P1 Detected — waiting for a free Claude agent INC-204 · checkout-api: ${alert.title}\n${ISSUE}`,
    );
  });

  it("names both proposals in the ready ping when the revert comes beside the fix", () => {
    expect(readyText(ready, DEFAULT_HANDLES)).toBe(
      `🚨 P1 checkout-api: Claude root-caused INC-204 + fix PR #412 (18/18 tests ✓) ready -> Open OnCall HUD\nOn call: @om\n${PR}`,
    );
    const both: IncidentIn<"ready"> = {
      ...ready,
      stage: { ...ready.stage, revert: { status: "preparing", commit: FAKE_SUSPECT } },
    };
    expect(readyText(both, SLACK_MENTION)).toBe(
      `🚨 P1 checkout-api: Claude root-caused INC-204 + fix PR #412 (18/18 tests ✓) and revert of 3f2a1c9 (preparing) ready -> Open OnCall HUD\nOn call: <@U0ONCALL>\n${PR}`,
    );
  });

  it("says a run without a count passed with its command", () => {
    const uncounted: IncidentIn<"ready"> = {
      ...ready,
      stage: {
        ...ready.stage,
        fix: {
          status: "tested",
          proposal: sampleFix({ tests: { kind: "uncounted", command: "make check" } }),
        },
      },
    };
    expect(readyText(uncounted, DEFAULT_HANDLES)).toContain("fix PR #412 (make check passed ✓)");
  });

  it("follows the merge through the watch to its end", () => {
    expect(watchingText(watching, 300_000, DEFAULT_HANDLES)).toBe(
      `✅ @om approved the fix for INC-204 (PR #412) via Even G2 — merged, watching errors for 5 min.\n${PR}`,
    );
    expect(
      resolvedText(
        sampleResolved(alert, { openedAt: 0, mergedAt: 1000, resolvedAt: 301_000 }),
        300_000,
        SLACK_MENTION,
      ),
    ).toBe(
      `✅ INC-204 resolved: no errors for 5 min after <@U0ONCALL> merged the fix (PR #412) via Even G2.\n${PR}`,
    );
    const regressed: IncidentIn<"regressed"> = {
      ...queued,
      stage: { phase: "regressed", merged, rollback: { status: "preparing" }, eventsSinceMerge: 4 },
    };
    expect(regressedText(regressed, DEFAULT_HANDLES)).toBe(
      `⚠️ @om errors continued on checkout-api after PR #412 merged for INC-204 (4 since the merge) — preparing a rollback; keep or roll back on OnCall HUD.\n${PR}`,
    );
  });

  it("pages the backup on every escalation and on a failure", () => {
    const escalated = (stage: IncidentIn<"escalated">["stage"]): IncidentIn<"escalated"> => ({
      ...queued,
      stage,
    });
    expect(
      escalatedText(
        escalated({ phase: "escalated", reason: "rejected", escalatedAt: 1 }),
        SLACK_MENTION,
      ),
    ).toBe(
      "❌ <@U0ONCALL> rejected the AI proposals for INC-204 — paging <@U0BACKUP> for manual triage.",
    );
    expect(
      escalatedText(
        escalated({ phase: "escalated", reason: "kept_after_regression", escalatedAt: 1, merged }),
        DEFAULT_HANDLES,
      ),
    ).toBe(
      `❌ @om kept PR #412 for INC-204 although errors continued — paging @maya for manual triage.\n${PR}`,
    );
    expect(
      escalatedText(
        escalated({ phase: "escalated", reason: "rolled_back", escalatedAt: 1, merged, rollback }),
        DEFAULT_HANDLES,
      ),
    ).toBe(
      "↩️ @om rolled back INC-204 via PR #414; the original error is back — paging @maya for manual triage.\nhttps://github.com/acme/checkout-api/pull/414",
    );
    expect(failedText(failed, DEFAULT_HANDLES)).toBe(
      `❌ Claude agent could not produce a fix for INC-204 (No test reproduced) — paging @maya for manual triage.\n${ISSUE}`,
    );
  });

  it("names the paired glasses a decision came from", () => {
    const by = { deviceId: "dev_0a1b2c3d4e5f", name: "Rahul's G2" };
    const approved: IncidentIn<"watching"> = {
      ...watching,
      stage: { ...watching.stage, merged: { ...watching.stage.merged, acceptedBy: by } },
    };
    expect(watchingText(approved, 300_000, DEFAULT_HANDLES)).toBe(
      `✅ @om approved the fix for INC-204 (PR #412) from Rahul's G2 — merged, watching errors for 5 min.\n${PR}`,
    );
    const escalated = (stage: IncidentIn<"escalated">["stage"]): IncidentIn<"escalated"> => ({
      ...queued,
      stage,
    });
    expect(
      escalatedText(
        escalated({ phase: "escalated", reason: "rejected", escalatedAt: 1, by }),
        DEFAULT_HANDLES,
      ),
    ).toBe(
      "❌ @om rejected the AI proposals for INC-204 from Rahul's G2 — paging @maya for manual triage.",
    );
    expect(
      escalatedText(
        escalated({
          phase: "escalated",
          reason: "rolled_back",
          escalatedAt: 1,
          merged,
          rollback: { ...rollback, acceptedBy: by },
        }),
        DEFAULT_HANDLES,
      ),
    ).toBe(
      "↩️ @om rolled back INC-204 via PR #414 from Rahul's G2; the original error is back — paging @maya for manual triage.\nhttps://github.com/acme/checkout-api/pull/414",
    );
    expect(mergeNote(by)).toBe("Approved on OnCall HUD from Rahul's G2 (device dev_0a1b2c3d4e5f).");
  });

  it("reads the handles from ONCALL_HANDLE and BACKUP_HANDLE", () => {
    expect(
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" })
        .handles,
    ).toEqual(DEFAULT_HANDLES);
    expect(DEFAULT_HANDLES).toEqual({ onCall: "@om", backup: "@maya" });
    expect(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        OWNER_SECRET: "0123456789abcdef0123456789abcdef",
        ONCALL_HANDLE: "<@U0ONCALL>",
        BACKUP_HANDLE: "",
      }).handles,
    ).toEqual({ onCall: "<@U0ONCALL>", backup: "@maya" });
  });
});
