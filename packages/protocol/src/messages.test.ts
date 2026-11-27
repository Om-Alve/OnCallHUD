import { describe, expect, it } from "vitest";
import {
  type ClientMessage,
  commandEvent,
  parseClientMessage,
  parseServerMessage,
} from "./messages";
import { SHA, samples, T0 } from "./test-fixtures";

const board = {
  type: "BOARD",
  serverTime: T0,
  services: ["checkout-api"],
  agents: { running: 0, max: 2 },
  incidents: [],
  recent: [],
} as const;

describe("parseServerMessage", () => {
  it("accepts an empty board, which is the standby status", () => {
    expect(parseServerMessage(board)).toEqual({ ok: true, message: board });
  });

  it("accepts a board with an incident in every open phase", () => {
    const incidents = [
      samples.queued,
      samples.diagnosing,
      samples.ready,
      samples.undo_window,
      samples.merging,
      samples.watching,
      samples.regressed,
    ];
    expect(parseServerMessage({ ...board, incidents })).toMatchObject({ ok: true });
  });

  it("accepts an ERROR that names the incident", () => {
    const error = {
      type: "ERROR",
      code: "not_acceptable",
      message: "Re-testing: INC-207 merged first",
      incidentId: "INC-204",
    };
    expect(parseServerMessage(error)).toEqual({ ok: true, message: error });
  });

  it("rejects a board whose agent limit is zero", () => {
    expect(parseServerMessage({ ...board, agents: { running: 0, max: 0 } })).toMatchObject({
      ok: false,
    });
  });

  it("rejects a test result of 0 of 0 dressed as uncounted", () => {
    const proposal = { tests: { kind: "uncounted", command: "npm test", passed: 0, total: 0 } };
    const ready = {
      ...samples.ready,
      stage: {
        ...samples.ready.stage,
        fix: {
          status: "tested",
          proposal: {
            ...(samples.ready.stage as { fix: { proposal: object } }).fix.proposal,
            ...proposal,
          },
        },
      },
    };
    expect(parseServerMessage({ ...board, incidents: [ready] })).toMatchObject({ ok: false });
  });

  it("rejects the old message types", () => {
    expect(parseServerMessage({ type: "STANDBY", serverTime: T0 })).toMatchObject({ ok: false });
    expect(parseServerMessage({ type: "INCIDENT_UPDATE", serverTime: T0 })).toMatchObject({
      ok: false,
    });
  });
});

describe("parseClientMessage", () => {
  const valid: ClientMessage[] = [
    { type: "SYNC" },
    { type: "ACCEPT", incidentId: "INC-204", proposal: "fix", headSha: SHA.fixHead },
    {
      type: "ACCEPT",
      incidentId: "INC-204",
      proposal: "rollback",
      headSha: SHA.rollbackHead,
      device: { deviceId: "g2-7f3a", name: "Rahul's G2" },
    },
    { type: "UNDO_ACCEPT", incidentId: "INC-204" },
    { type: "REJECT", incidentId: "INC-204", device: { deviceId: "g2-7f3a", name: "Rahul's G2" } },
    { type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also warn to Sentry" },
    { type: "VOICE_TWEAK", incidentId: "INC-204", sampleRate: 16000, pcmBase64: "AAAAAA==" },
    { type: "RUNBOOK_STEP_CHECK", incidentId: "INC-204", stepIndex: 1, checked: true },
  ];

  it.each(valid)("accepts $type", (message) => {
    expect(parseClientMessage(message)).toEqual({ ok: true, message });
  });

  it.each([
    [{ type: "ACCEPT", incidentId: "INC-204", headSha: SHA.fixHead }],
    [{ type: "ACCEPT", incidentId: "INC-204", proposal: "fix" }],
    [{ type: "ACCEPT", incidentId: "INC-204", proposal: "fix", headSha: "4f6c2a1" }],
    [{ type: "ACCEPT", incidentId: "INC-204", proposal: "hotfix", headSha: SHA.fixHead }],
    [{ type: "REJECT", incidentId: "INC-204", device: { deviceId: "", name: "Rahul's G2" } }],
    [{ type: "ACCEPT_FIX", incidentId: "INC-204" }],
  ])("rejects %o", (message) => {
    expect(parseClientMessage(message)).toMatchObject({ ok: false });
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
});

describe("commandEvent", () => {
  const by = { deviceId: "g2-7f3a", name: "Rahul's G2" };

  it("turns an accept into the accept event with the proposal, head and device", () => {
    expect(
      commandEvent(
        {
          type: "ACCEPT",
          incidentId: "INC-204",
          proposal: "revert",
          headSha: SHA.revertHead,
          device: by,
        },
        T0,
      ),
    ).toEqual({ type: "accept", proposal: "revert", headSha: SHA.revertHead, at: T0, by });
  });

  it("maps the other commands", () => {
    expect(commandEvent({ type: "UNDO_ACCEPT", incidentId: "INC-204" }, T0)).toEqual({
      type: "undo",
    });
    expect(commandEvent({ type: "REJECT", incidentId: "INC-204" }, T0)).toEqual({
      type: "reject",
      at: T0,
    });
    expect(
      commandEvent({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "log it" }, T0),
    ).toEqual({ type: "revise_requested", instruction: "log it", via: "text" });
    expect(
      commandEvent(
        { type: "RUNBOOK_STEP_CHECK", incidentId: "INC-204", stepIndex: 2, checked: false },
        T0,
      ),
    ).toEqual({ type: "runbook_step_checked", stepIndex: 2, checked: false });
  });
});
