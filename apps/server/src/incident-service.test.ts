import type { ServerMessage } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { createFakePorts, type FakePorts } from "./fakes";
import { IncidentService } from "./incident-service";
import type { Alert } from "./ports";
import { MemoryStateStore, type StateStore } from "./state";

const OPENED_AT = 1_764_000_000_000;

const alert: Alert = {
  issueId: "6012345678",
  service: "checkout-api",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "checkout(src/checkout.ts)",
  issueUrl: "https://acme.sentry.io/issues/6012345678/",
  level: "error",
};

function fakeClock(start: number) {
  let now = start;
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  return {
    now: () => now,
    setTimer(fn: () => void, ms: number) {
      const timer = { at: now + ms, fn, done: false };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
    advance(ms: number) {
      now += ms;
      for (const timer of timers) {
        if (!timer.done && timer.at <= now) {
          timer.done = true;
          timer.fn();
        }
      }
    },
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(
  failures: Parameters<typeof createFakePorts>[0] = { stepMs: 0 },
  state: StateStore = new MemoryStateStore(),
) {
  const ports: FakePorts = createFakePorts(failures);
  const clock = fakeClock(OPENED_AT);
  const logged: string[] = [];
  const service = new IncidentService({
    ports,
    services: ["checkout-api"],
    handles: { onCall: "@om", backup: "@maya" },
    now: clock.now,
    state,
    setTimer: clock.setTimer,
    log: (message) => logged.push(message),
  });
  const messages: ServerMessage[] = [];
  service.subscribe((message) => messages.push(message));
  return { service, ports, clock, logged, messages };
}

function phase(service: IncidentService): string {
  const snapshot = service.snapshot();
  return snapshot.type === "INCIDENT_UPDATE" ? snapshot.incident.phase : snapshot.type;
}

function chatTexts(ports: FakePorts): string[] {
  return ports.chat.flatMap((chat) => chat.posts.map((post) => `${post.audience}: ${post.text}`));
}

async function openReady() {
  const context = setup();
  context.service.openFromAlert(alert);
  await flush();
  expect(phase(context.service)).toBe("ready");
  return context;
}

describe("IncidentService", () => {
  it("continues the incident numbers kept in a shared state store", async () => {
    const state = new MemoryStateStore();
    const first = setup({ stepMs: 0 }, state);
    expect(first.service.openFromAlert(alert)).toEqual({ incidentId: "INC-204" });
    const second = setup({ stepMs: 0 }, state);
    expect(second.service.openFromAlert(alert)).toEqual({ incidentId: "INC-205" });
    expect(state.load()).toEqual({ nextIncidentNumber: 206 });
    await flush();
  });

  it("reaches ready with the diagnosis, error series and log page", async () => {
    const { service, ports } = await openReady();
    const snapshot = service.snapshot();
    expect(snapshot.type === "INCIDENT_UPDATE" && snapshot.incident).toMatchObject({
      incidentId: "INC-204",
      severity: "P1",
      errorRateSeries: [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42],
      notionIncidentPageId: "fake-notion-INC-204",
      diagnosis: { pullRequest: { number: 412, status: "DRAFT" } },
    });
    expect(chatTexts(ports)).toEqual([
      "incidents: 🚨 P1 Detected — Claude agent triaging... INC-204 · checkout-api: TypeError: Cannot read properties of undefined (reading 'price')\nhttps://acme.sentry.io/issues/6012345678/",
      "incidents: 🚨 P1 checkout-api: Claude root-caused + PR #412 ready (18/18 tests ✓) -> Open OnCall HUD\nOn call: @om\nhttps://github.com/acme/checkout-api/pull/412",
    ]);
    expect(ports.chat[0]?.posts[1]?.threadRef).toBe("fake-chat-1");
  });

  it("does not merge when the accept is undone inside the window", async () => {
    const { service, ports, clock } = await openReady();
    expect(service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" })).toEqual({ ok: true });
    clock.advance(2999);
    expect(service.command({ type: "UNDO_ACCEPT", incidentId: "INC-204" })).toEqual({ ok: true });
    clock.advance(10_000);
    await flush();
    expect(phase(service)).toBe("ready");
    expect(ports.sourceControl.mergeCalls).toEqual([]);
    expect(chatTexts(ports)).toHaveLength(2);
  });

  it("starts a fresh window when accepted again after an undo", async () => {
    const { service, ports, clock } = await openReady();
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(1000);
    service.command({ type: "UNDO_ACCEPT", incidentId: "INC-204" });
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(2500);
    await flush();
    expect(phase(service)).toBe("undo_window");
    expect(ports.sourceControl.mergeCalls).toEqual([]);
    clock.advance(500);
    await flush();
    expect(ports.sourceControl.mergeCalls).toHaveLength(1);
  });

  it("keeps the pending merge when late metrics arrive during the undo window", async () => {
    const { service, ports, clock } = setup();
    let deliverSeries: (series: number[]) => void = () => {};
    ports.metrics.errorRateSeries = () =>
      new Promise((resolve) => {
        deliverSeries = resolve;
      });
    service.openFromAlert(alert);
    await flush();
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(1000);
    deliverSeries([5, 6, 7]);
    await flush();
    expect(phase(service)).toBe("undo_window");
    clock.advance(2000);
    await flush();
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);
    expect(service.snapshot()).toMatchObject({
      type: "STANDBY",
      recent: [{ incidentId: "INC-204", outcome: "resolved" }],
    });
  });

  it("merges once and posts the resolution when the window elapses", async () => {
    const { service, ports, clock, messages } = await openReady();
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    expect(service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" })).toEqual({
      ok: false,
      code: "illegal_command",
      message: "Already accepted. It merges in a moment unless you undo.",
    });
    clock.advance(3000);
    expect(service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" })).toMatchObject({
      ok: false,
    });
    await flush();

    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);
    expect(chatTexts(ports).slice(2)).toEqual([
      "incidents+status: ✅ @om approved Claude fix (PR #412) via Even G2 — deploying.\nhttps://github.com/acme/checkout-api/pull/412",
    ]);
    const final = messages.at(-1);
    expect(final?.type === "INCIDENT_UPDATE" && final.incident).toMatchObject({
      phase: "resolved",
      resolvedAt: OPENED_AT + 3000,
      diagnosis: { pullRequest: { status: "MERGED" } },
    });
    expect(ports.incidentLog.postMortems.map((p) => p.mttrMs)).toEqual([3000]);
    expect(service.snapshot()).toEqual({
      type: "STANDBY",
      serverTime: OPENED_AT + 3000,
      services: ["checkout-api"],
      recent: [
        {
          incidentId: "INC-204",
          service: "checkout-api",
          outcome: "resolved",
          closedAt: OPENED_AT + 3000,
        },
      ],
    });
  });

  it("hands the post-mortem every tweak applied before the merge", async () => {
    const { service, ports, clock } = await openReady();
    clock.advance(5000);
    service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Return 422" });
    await flush();
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(3000);
    await flush();
    expect(ports.incidentLog.postMortems.map((p) => p.incident)).toMatchObject([
      {
        phase: "resolved",
        appliedTweaks: [{ instruction: "Return 422", via: "text", appliedAt: OPENED_AT + 5000 }],
      },
    ]);
  });

  it("releases the fixer's workspace when the incident resolves, escalates or fails", async () => {
    const resolved = await openReady();
    resolved.service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    expect(resolved.ports.fixer.released).toEqual([]);
    resolved.clock.advance(3000);
    await flush();
    expect(resolved.ports.fixer.released).toEqual(["INC-204"]);

    const escalated = await openReady();
    escalated.service.command({ type: "REJECT_FIX", incidentId: "INC-204" });
    expect(escalated.ports.fixer.released).toEqual(["INC-204"]);

    const failed = setup({ stepMs: 0, fixerFailsWith: new Error("no fix") });
    failed.service.openFromAlert(alert);
    await flush();
    expect(failed.ports.fixer.released).toEqual(["INC-204"]);
  });

  it("returns to ready with a notice and posts nothing when the merge fails", async () => {
    const { service, ports, clock } = setup({
      stepMs: 0,
      mergeFailsWith: new Error("Base branch was modified\nretry later"),
    });
    service.openFromAlert(alert);
    await flush();
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(3000);
    await flush();

    const snapshot = service.snapshot();
    expect(snapshot.type === "INCIDENT_UPDATE" && snapshot.incident).toMatchObject({
      phase: "ready",
      notice: "Merge failed: Base branch was modified",
    });
    expect(chatTexts(ports)).toHaveLength(2);
    expect(ports.incidentLog.postMortems).toEqual([]);
  });

  it("refuses to merge a PR whose branch moved after the tests ran", async () => {
    const { service, ports, clock, logged } = await openReady();
    ports.sourceControl.pushOutsideAgent("1111111111111111111111111111111111111111");
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(3000);
    await flush();

    const snapshot = service.snapshot();
    expect(snapshot.type === "INCIDENT_UPDATE" && snapshot.incident).toMatchObject({
      phase: "ready",
      notice: "PR changed after tests ran. Review it again.",
      diagnosis: { pullRequest: { status: "DRAFT" } },
    });
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.headSha)).toEqual([
      "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
    ]);
    expect(chatTexts(ports)).toHaveLength(2);
    expect(ports.incidentLog.postMortems).toEqual([]);
    expect(logged).toContain(
      "Merge refused for INC-204: head 1111111111111111111111111111111111111111 is not the tested 4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
    );
  });

  it("merges the head the tweak pushed and tested", async () => {
    const { service, ports, clock } = await openReady();
    service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also log it" });
    await flush();
    expect(phase(service)).toBe("ready");
    ports.sourceControl.pushOutsideAgent("9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0");
    service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
    clock.advance(3000);
    await flush();
    expect(phase(service)).toBe("STANDBY");
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.headSha)).toEqual([
      "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0",
    ]);
  });

  it("finishes the diagnosis when chat posts fail", async () => {
    const { service, logged } = setup({ stepMs: 0, chatFailsWith: new Error("slack down") });
    service.openFromAlert(alert);
    await flush();
    expect(phase(service)).toBe("ready");
    expect(logged).toEqual(["Chat triage post failed for INC-204", "Chat post failed for INC-204"]);
  });

  it("ignores a second alert while one is active", async () => {
    const { service, ports } = setup();
    expect(service.openFromAlert(alert)).toEqual({ incidentId: "INC-204" });
    expect(service.openFromAlert(alert)).toEqual({ duplicate: true });
    await flush();
    expect(ports.fixer.diagnoseCalls).toHaveLength(1);
    expect(ports.incidentLog.created.map((incident) => incident.incidentId)).toEqual(["INC-204"]);
  });

  it("fails the incident and moves it to recent when the fixer gives up", async () => {
    const { service, messages } = setup({
      stepMs: 0,
      fixerFailsWith: new Error("Could not reproduce"),
    });
    service.openFromAlert(alert);
    await flush();
    const final = messages.at(-1);
    expect(final?.type === "INCIDENT_UPDATE" && final.incident).toMatchObject({
      phase: "failed",
      reason: "Could not reproduce",
    });
    expect(service.snapshot()).toMatchObject({
      type: "STANDBY",
      recent: [{ incidentId: "INC-204", outcome: "failed", closedAt: OPENED_AT }],
    });
    expect(service.openFromAlert(alert)).toEqual({ incidentId: "INC-205" });
  });

  it("pages the backup and marks the log when the fixer gives up", async () => {
    const { service, ports } = setup({
      stepMs: 0,
      fixerFailsWith: new Error("Could not reproduce"),
    });
    service.openFromAlert(alert);
    await flush();
    expect(chatTexts(ports).slice(1)).toEqual([
      "incidents: ❌ Claude agent could not produce a fix for INC-204 (Could not reproduce) — paging @maya for manual triage.\nhttps://acme.sentry.io/issues/6012345678/",
    ]);
    expect(ports.chat[0]?.posts[1]?.threadRef).toBe("fake-chat-1");
    expect(
      ports.incidentLog.needsHuman.map(({ incident, reason }) => [incident.incidentId, reason]),
    ).toEqual([["INC-204", "agent_failed"]]);
  });

  it("closes the PR, pages the backup and marks the log when the fix is rejected", async () => {
    const { service, ports } = await openReady();
    expect(service.command({ type: "REJECT_FIX", incidentId: "INC-204" })).toEqual({ ok: true });
    await flush();
    expect(ports.sourceControl.closeCalls.map(({ pullRequest }) => pullRequest.number)).toEqual([
      412,
    ]);
    expect(chatTexts(ports).slice(2)).toEqual([
      "incidents: ❌ @om rejected AI fix (PR #412) — paging @maya for manual triage.\nhttps://github.com/acme/checkout-api/pull/412",
    ]);
    expect(
      ports.incidentLog.needsHuman.map(({ incident, reason }) => [incident.incidentId, reason]),
    ).toEqual([["INC-204", "rejected"]]);
  });

  it("refreshes the error series every 20 s until the incident closes", async () => {
    const { service, ports, clock, messages } = setup();
    const answers = [
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12],
    ];
    let calls = 0;
    ports.metrics.errorRateSeries = async () =>
      answers[Math.min(calls++, answers.length - 1)] ?? [];
    const seriesSeen = () =>
      messages.flatMap((message) =>
        message.type === "INCIDENT_UPDATE" ? [message.incident.errorRateSeries.at(-1)] : [],
      );
    service.openFromAlert(alert);
    await flush();
    expect(phase(service)).toBe("ready");
    expect(calls).toBe(1);

    clock.advance(19_999);
    await flush();
    expect(calls).toBe(1);
    clock.advance(1);
    await flush();
    expect(calls).toBe(2);
    const snapshot = service.snapshot();
    expect(snapshot.type === "INCIDENT_UPDATE" && snapshot.incident.errorRateSeries).toEqual(
      answers[1],
    );

    const updatesBefore = messages.length;
    clock.advance(20_000);
    await flush();
    expect(calls).toBe(3);
    expect(messages).toHaveLength(updatesBefore);

    service.command({ type: "REJECT_FIX", incidentId: "INC-204" });
    await flush();
    clock.advance(60_000);
    await flush();
    expect(calls).toBe(3);
    expect(seriesSeen().at(-1)).toBe(12);
  });

  it("rejects commands for an incident that is not active", async () => {
    const { service } = await openReady();
    expect(service.command({ type: "REJECT_FIX", incidentId: "INC-999" })).toEqual({
      ok: false,
      code: "unknown_incident",
      message: "That incident is no longer active.",
    });
    expect(phase(service)).toBe("ready");
  });

  describe("voice tweak", () => {
    const voice = (incidentId = "INC-204") => ({
      type: "VOICE_TWEAK" as const,
      incidentId,
      sampleRate: 16000 as const,
      pcmBase64: "AAAAAAAA",
    });

    it("is refused while triaging without calling the transcriber", async () => {
      const { service, ports } = setup({ stepMs: 50 });
      service.openFromAlert(alert);
      expect(await service.voiceTweak(voice())).toEqual({
        ok: false,
        code: "illegal_command",
        message: "Claude is still diagnosing. Wait for the fix card.",
      });
      expect(ports.transcriber.calls).toEqual([]);
    });

    it("changes nothing when the incident left ready before the transcript arrived", async () => {
      const { service, ports, messages } = await openReady();
      let hear: (text: string) => void = () => {};
      ports.transcriber.transcribe = () =>
        new Promise((resolve) => {
          hear = resolve;
        });
      const pending = service.voiceTweak(voice());
      service.command({ type: "ACCEPT_FIX", incidentId: "INC-204" });
      const before = messages.length;
      hear("Also log a warning before returning 400");
      expect(await pending).toEqual({
        ok: false,
        code: "illegal_command",
        message: "The fix is about to merge. Undo first to change it.",
      });
      expect(messages.length).toBe(before);
      expect(phase(service)).toBe("undo_window");
      expect(ports.fixer.tweakCalls).toEqual([]);
    });

    it.each([
      ["an empty transcript", ""],
      ["one word of noise", "Um."],
    ])("answers %s with the human message and leaves the incident ready", async (_name, heard) => {
      const { service, ports } = await openReady();
      ports.transcriber.transcribe = async () => heard;
      expect(await service.voiceTweak(voice())).toEqual({
        ok: false,
        code: "not_understood",
        message: "Didn't catch that. Hold and speak again.",
      });
      expect(phase(service)).toBe("ready");
      expect(ports.fixer.tweakCalls).toEqual([]);
    });

    it("answers a failed transcription with the human message", async () => {
      const { service, logged } = setup({ stepMs: 0, transcript: "" });
      service.openFromAlert(alert);
      await flush();
      expect(await service.voiceTweak(voice())).toMatchObject({
        message: "Didn't catch that. Hold and speak again.",
      });
      expect(logged).toEqual(["Transcription failed for INC-204"]);
    });

    it("revises the PR with the transcript and posts exactly one chat line", async () => {
      const { service, ports, messages } = await openReady();
      ports.transcriber.transcribe = async () => "  Also log a warning before returning 400.  ";
      expect(await service.voiceTweak(voice())).toEqual({ ok: true });
      const tweaking = messages.find(
        (m) => m.type === "INCIDENT_UPDATE" && m.incident.phase === "tweaking",
      );
      expect(tweaking?.type === "INCIDENT_UPDATE" && tweaking.incident).toMatchObject({
        instruction: "Also log a warning before returning 400.",
      });
      await flush();
      const snapshot = service.snapshot();
      expect(snapshot.type === "INCIDENT_UPDATE" && snapshot.incident).toMatchObject({
        phase: "ready",
        diagnosis: {
          proposedFixOneLiner: "Log a warning before returning 400",
          pullRequest: { testsPassed: 19, testsTotal: 19 },
        },
      });
      expect(chatTexts(ports).slice(2)).toEqual([
        'incidents: 🎙️ @om asked Claude via Even G2: "Also log a warning before returning 400." — PR #412 updated (19/19 tests ✓).\nhttps://github.com/acme/checkout-api/pull/412',
      ]);
      expect(ports.chat[0]?.posts[2]?.threadRef).toBe("fake-chat-1");
    });

    it("posts nothing when the tweak fails", async () => {
      const { service, ports } = await openReady();
      ports.fixer.tweak = async () => {
        throw new Error("tests failed");
      };
      expect(await service.voiceTweak(voice())).toEqual({ ok: true });
      await flush();
      expect(service.snapshot()).toMatchObject({
        incident: { phase: "ready", notice: "Tweak failed: tests failed" },
      });
      expect(chatTexts(ports)).toHaveLength(2);
    });
  });
});
