import { describe, expect, it } from "vitest";
import type { IncidentIn } from "./incident";
import type { ClientMessage, ServerMessage } from "./messages";
import { parseClientMessage, parseServerMessage } from "./messages";

const readyIncident: IncidentIn<"ready"> = {
  incidentId: "INC-204",
  service: "checkout-api",
  severity: "P1",
  sentryIssueUrl: "https://sentry.io/organizations/acme/issues/1",
  errorRateSeries: [0, 0, 3, 18, 42],
  openedAt: 1_764_000_000_000,
  phase: "ready",
  diagnosis: {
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
  },
};

describe("parseServerMessage", () => {
  const valid: ServerMessage[] = [
    {
      type: "STANDBY",
      serverTime: 1_764_000_000_000,
      services: ["checkout-api", "auth-api"],
      recent: [
        {
          incidentId: "INC-203",
          service: "auth-api",
          outcome: "resolved",
          closedAt: 1_763_990_000_000,
        },
      ],
    },
    {
      type: "INCIDENT_UPDATE",
      serverTime: 1_764_000_000_000,
      incident: readyIncident,
    },
    { type: "ERROR", code: "illegal_transition", message: "ready does not accept undo" },
  ];

  it.each(valid)("accepts $type", (message) => {
    expect(parseServerMessage(message)).toEqual({ ok: true, message });
  });

  it("rejects an unknown type", () => {
    expect(parseServerMessage({ type: "INCIDENT_READY" })).toMatchObject({ ok: false });
  });

  it("rejects a diagnosis whose root cause has 39 characters", () => {
    const rootCauseOneLiner = "x".repeat(39);
    const result = parseServerMessage({
      type: "INCIDENT_UPDATE",
      serverTime: 1_764_000_000_000,
      incident: { ...readyIncident, diagnosis: { ...readyIncident.diagnosis, rootCauseOneLiner } },
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("rootCauseOneLiner");
  });

  it("accepts a root cause of exactly 38 characters", () => {
    const rootCauseOneLiner = "x".repeat(38);
    const result = parseServerMessage({
      type: "INCIDENT_UPDATE",
      serverTime: 1_764_000_000_000,
      incident: { ...readyIncident, diagnosis: { ...readyIncident.diagnosis, rootCauseOneLiner } },
    });
    expect(result.ok).toBe(true);
  });

  it("rejects a triaging incident that carries a diagnosis", () => {
    const result = parseServerMessage({
      type: "INCIDENT_UPDATE",
      serverTime: 1_764_000_000_000,
      incident: { ...readyIncident, phase: "triaging", steps: [] },
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("diagnosis");
  });
});

describe("parseClientMessage", () => {
  const valid: ClientMessage[] = [
    { type: "SYNC" },
    { type: "ACCEPT_FIX", incidentId: "INC-204" },
    { type: "UNDO_ACCEPT", incidentId: "INC-204" },
    { type: "REJECT_FIX", incidentId: "INC-204" },
    { type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also log a warning to Sentry" },
    { type: "RUNBOOK_STEP_CHECK", incidentId: "INC-204", stepIndex: 2, checked: true },
  ];

  it.each(valid)("accepts $type", (message) => {
    expect(parseClientMessage(message)).toEqual({ ok: true, message });
  });

  it("rejects an unknown type", () => {
    expect(parseClientMessage({ type: "VOICE_NOTE", incidentId: "INC-204" })).toMatchObject({
      ok: false,
    });
  });

  describe("VOICE_TWEAK", () => {
    // Zero bytes in base64: "AAAA" per three bytes, then the padded tail.
    const pcm = (bytes: number) =>
      "AAAA".repeat(Math.floor(bytes / 3)) + ["", "AA==", "AAA="][bytes % 3];
    const voice = (pcmBase64: string, sampleRate = 16000) => ({
      type: "VOICE_TWEAK",
      incidentId: "INC-204",
      sampleRate,
      pcmBase64,
    });

    it("accepts 1.5 s of audio", () => {
      const message = voice(pcm(48_000));
      expect(parseClientMessage(message)).toEqual({ ok: true, message });
    });

    it("accepts exactly 10.5 s and rejects one sample more", () => {
      expect(parseClientMessage(voice(pcm(336_000))).ok).toBe(true);
      const over = parseClientMessage(voice(pcm(336_002)));
      expect(over.ok).toBe(false);
      expect(!over.ok && over.error).toContain("longer than 10.5 s of audio");
    });

    it("rejects any sample rate but 16000", () => {
      const result = parseClientMessage(voice(pcm(3200), 44100));
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toContain("sampleRate");
    });

    it("rejects a payload that is not base64 or not whole samples", () => {
      expect(parseClientMessage(voice("not base64!")).ok).toBe(false);
      expect(parseClientMessage(voice(pcm(3)))).toMatchObject({ ok: false });
    });
  });

  it("rejects a command without an incidentId", () => {
    const result = parseClientMessage({ type: "ACCEPT_FIX" });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("incidentId");
  });

  it("rejects a non-object", () => {
    expect(parseClientMessage("ACCEPT_FIX")).toMatchObject({ ok: false });
  });
});
