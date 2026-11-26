import type { Incident, IncidentIn } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HANDLES,
  escalatedText,
  failedText,
  type Handles,
  readyText,
  resolvedText,
  triageText,
} from "./chat-text";
import { loadConfig } from "./config";
import { FAKE_DIAGNOSIS } from "./fakes";
import type { Alert } from "./ports";

const alert: Alert = {
  issueId: "6012345678",
  service: "checkout-api",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "checkout(src/checkout.ts)",
  issueUrl: "https://acme.sentry.io/issues/6012345678/",
  level: "error",
};

const incident: Incident = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1",
  sentryIssueUrl: "https://acme.sentry.io/issues/6012345678/",
  errorRateSeries: [],
  openedAt: 0,
  phase: "triaging",
  steps: [],
};

const failed: IncidentIn<"failed"> = { ...incident, phase: "failed", reason: "No test reproduced" };

const SLACK_MENTION: Handles = { onCall: "<@U0ONCALL>", backup: "<@U0BACKUP>" };

describe("chat texts", () => {
  it("names the Sentry issue on its own line in the triage post", () => {
    expect(triageText(incident, alert)).toBe(
      "🚨 P1 Detected — Claude agent triaging... INC-204 · checkout-api: TypeError: Cannot read properties of undefined (reading 'price')\nhttps://acme.sentry.io/issues/6012345678/",
    );
  });

  it("uses the default handles", () => {
    expect(DEFAULT_HANDLES).toEqual({ onCall: "@om", backup: "@maya" });
    expect(readyText(incident, FAKE_DIAGNOSIS, DEFAULT_HANDLES)).toBe(
      "🚨 P1 checkout-api: Claude root-caused + PR #412 ready (18/18 tests ✓) -> Open OnCall HUD\nOn call: @om\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(resolvedText(FAKE_DIAGNOSIS, DEFAULT_HANDLES)).toBe(
      "✅ @om approved Claude fix (PR #412) via Even G2 — deploying.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(escalatedText(FAKE_DIAGNOSIS, DEFAULT_HANDLES)).toBe(
      "❌ @om rejected AI fix (PR #412) — paging @maya for manual triage.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(failedText(failed, DEFAULT_HANDLES)).toBe(
      "❌ Claude agent could not produce a fix for INC-204 (No test reproduced) — paging @maya for manual triage.\nhttps://acme.sentry.io/issues/6012345678/",
    );
  });

  it("passes a Slack mention through unescaped", () => {
    expect(readyText(incident, FAKE_DIAGNOSIS, SLACK_MENTION)).toBe(
      "🚨 P1 checkout-api: Claude root-caused + PR #412 ready (18/18 tests ✓) -> Open OnCall HUD\nOn call: <@U0ONCALL>\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(resolvedText(FAKE_DIAGNOSIS, SLACK_MENTION)).toBe(
      "✅ <@U0ONCALL> approved Claude fix (PR #412) via Even G2 — deploying.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(escalatedText(FAKE_DIAGNOSIS, SLACK_MENTION)).toBe(
      "❌ <@U0ONCALL> rejected AI fix (PR #412) — paging <@U0BACKUP> for manual triage.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(failedText(failed, SLACK_MENTION)).toBe(
      "❌ Claude agent could not produce a fix for INC-204 (No test reproduced) — paging <@U0BACKUP> for manual triage.\nhttps://acme.sentry.io/issues/6012345678/",
    );
  });

  it("reads the handles from ONCALL_HANDLE and BACKUP_HANDLE", () => {
    expect(
      loadConfig({ SENTRY_WEBHOOK_SECRET: "x", HUD_TOKEN: "0123456789abcdef0123456789abcdef" })
        .handles,
    ).toEqual({
      onCall: "@om",
      backup: "@maya",
    });
    expect(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        HUD_TOKEN: "0123456789abcdef0123456789abcdef",
        ONCALL_HANDLE: "<@U0ONCALL>",
        BACKUP_HANDLE: "",
      }).handles,
    ).toEqual({ onCall: "<@U0ONCALL>", backup: "@maya" });
  });
});
