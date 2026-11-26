import type { ServerMessage } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { nextTickIn, reduce } from "./reduce";
import { type AppEvent, type AppState, type Effect, initialState } from "./state";
import {
  at,
  DIAGNOSIS,
  escalated,
  executing,
  failed,
  ready,
  readyWithDetail,
  readyWithoutRunbook,
  resolved,
  standby,
  stateWith,
  triaging,
  tweaking,
  undoWindow,
  update,
} from "./test-fixtures";
import { micOpen, type ReadyNav, type View, type Voice } from "./view";

const T0 = at(19, 20);
const SYNC: Effect = { type: "send", message: { type: "SYNC" } };
const ACCEPT: Effect = { type: "send", message: { type: "ACCEPT_FIX", incidentId: "INC-204" } };

const readyView = (nav: ReadyNav, incident = ready): AppState =>
  stateWith({ phase: "ready", incident, nav }, T0);
const cockpit = (cursor: ReadyNav["cursor"] = "accept", incident = ready) =>
  readyView({ open: "cockpit", cursor }, incident);
const acceptConfirm = (hold: Extract<ReadyNav, { open: "accept" }>["hold"] = { kind: "idle" }) =>
  readyView({ open: "accept", cursor: "accept", hold });

function run(state: AppState, events: [AppEvent, number][]) {
  const effects: Effect[] = [];
  let s = state;
  for (const [event, now] of events) {
    const step = reduce(s, event, now);
    s = step.state;
    effects.push(...step.effects);
  }
  return { state: s, effects };
}

describe("standby input", () => {
  const online = stateWith({ phase: "standby", standby }, T0);

  it("sends SYNC on tap and changes nothing else", () => {
    expect(reduce(online, { type: "tap" }, T0)).toEqual({ state: online, effects: [SYNC] });
  });

  it("exits on double tap", () => {
    expect(reduce(online, { type: "double_tap" }, T0).effects).toEqual([{ type: "exit" }]);
  });
});

describe("cockpit input", () => {
  it("moves the cursor down and up and clamps at both ends", () => {
    const down = (s: AppState) => reduce(s, { type: "scroll_down" }, T0).state.view;
    const up = (s: AppState) => reduce(s, { type: "scroll_up" }, T0).state.view;
    expect(down(cockpit("accept"))).toEqual(cockpit("voice").view);
    expect(down(cockpit("voice"))).toEqual(cockpit("reject").view);
    expect(down(cockpit("reject"))).toEqual(cockpit("runbook").view);
    expect(down(cockpit("runbook"))).toEqual(cockpit("runbook").view);
    expect(up(cockpit("reject"))).toEqual(cockpit("voice").view);
    expect(up(cockpit("voice"))).toEqual(cockpit("accept").view);
    expect(up(cockpit("accept"))).toEqual(cockpit("accept").view);
  });

  it("stops at REJECT when no runbook matched", () => {
    const view = reduce(cockpit("reject", readyWithoutRunbook), { type: "scroll_down" }, T0).state
      .view;
    expect(view).toEqual(cockpit("reject", readyWithoutRunbook).view);
  });

  it("opens the accept confirm on tap at ACCEPT without sending anything", () => {
    expect(reduce(cockpit("accept"), { type: "tap" }, T0)).toEqual({
      state: acceptConfirm(),
      effects: [],
    });
  });

  it("opens the reject confirm on tap at REJECT", () => {
    expect(reduce(cockpit("reject"), { type: "tap" }, T0)).toEqual({
      state: readyView({ open: "reject", cursor: "reject", sent: false }),
      effects: [],
    });
  });

  it("opens the runbook at its first step on tap at RUNBOOK", () => {
    expect(reduce(cockpit("runbook"), { type: "tap" }, T0).state).toEqual(
      readyView({ open: "runbook", cursor: "runbook", step: 0 }),
    );
  });

  it("opens the runbook on double tap from any cursor position", () => {
    expect(reduce(cockpit("reject"), { type: "double_tap" }, T0).state).toEqual(
      readyView({ open: "runbook", cursor: "reject", step: 0 }),
    );
  });

  it("ignores double tap when no runbook matched", () => {
    const state = cockpit("accept", readyWithoutRunbook);
    expect(reduce(state, { type: "double_tap" }, T0)).toEqual({ state, effects: [] });
  });

  it("opens the voice screen idle on tap at VOICE, with the microphone still closed", () => {
    expect(reduce(cockpit("voice"), { type: "tap" }, T0)).toEqual({
      state: readyView({ open: "voice", cursor: "voice", voice: { kind: "idle" } }),
      effects: [],
    });
  });
});

describe("accept confirm", () => {
  it("sends ACCEPT_FIX once, on the tick that reaches 2 s of holding", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 1000],
      [{ type: "tick" }, T0 + 1999],
    ]);
    expect(step.effects).toEqual([]);
    const fired = reduce(step.state, { type: "tick" }, T0 + 2000);
    expect(fired.effects).toEqual([ACCEPT]);
    expect(fired.state.view).toEqual(acceptConfirm({ kind: "sent" }).view);
  });

  it("does not send again on later ticks or on the release", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 2000],
      [{ type: "tick" }, T0 + 2100],
      [{ type: "hold_end" }, T0 + 2300],
      [{ type: "tick" }, T0 + 4000],
    ]);
    expect(step.effects).toEqual([ACCEPT]);
  });

  it("does not send when the ring is released at 1.9 s, and says it was released early", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 1900],
      [{ type: "hold_end" }, T0 + 1900],
      [{ type: "tick" }, T0 + 2500],
    ]);
    expect(step.effects).toEqual([]);
    expect(step.state.view).toEqual(acceptConfirm({ kind: "released_early" }).view);
  });

  it("does not send from the release even when the threshold tick never came", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 2300],
    ]);
    expect(step.effects).toEqual([]);
  });

  it("never counts a hold that started on the cockpit: that hold is voice", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 2000],
      [{ type: "hold_end" }, T0 + 2500],
      [{ type: "tick" }, T0 + 3000],
    ]);
    expect(step.effects.map((e) => e.type)).toEqual(["mic_start", "mic_stop", "send_voice"]);
    expect(step.effects).not.toContainEqual(ACCEPT);
  });

  it("starts a new hold after an early release", () => {
    const step = run(acceptConfirm({ kind: "released_early" }), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 2000],
    ]);
    expect(step.effects).toEqual([ACCEPT]);
  });

  it("goes back to the cockpit on tap, scroll or double tap, cancelling a hold", () => {
    for (const type of ["tap", "scroll_up", "scroll_down", "double_tap"] as const) {
      const step = run(acceptConfirm({ kind: "holding", since: T0 }), [
        [{ type }, T0 + 500],
        [{ type: "tick" }, T0 + 2500],
      ]);
      expect(step.state.view).toEqual(cockpit("accept").view);
      expect(step.effects).toEqual([]);
    }
  });

  it("never sends when a snapshot for another phase arrives mid-hold", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_message", message: update(tweaking) }, T0 + 600],
      [{ type: "tick" }, T0 + 2000],
      [{ type: "hold_end" }, T0 + 2500],
    ]);
    expect(step.effects).toEqual([{ type: "persist", message: update(tweaking) }]);
    expect(step.state.view).toEqual({
      phase: "tweaking",
      incident: {
        ...tweaking,
        diagnosis: { ...DIAGNOSIS, proposedFixOneLiner: "Guard empty cart → return 400" },
      },
      nav: null,
    });
  });

  it("keeps holding through a newer snapshot of the same ready incident", () => {
    const newer = { ...ready, errorRateSeries: [1, 2, 3] };
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_message", message: update(newer) }, T0 + 600],
      [{ type: "tick" }, T0 + 2000],
    ]);
    expect(step.effects).toEqual([{ type: "persist", message: update(newer) }, ACCEPT]);
  });
});

describe("reject confirm", () => {
  const confirm = readyView({ open: "reject", cursor: "reject", sent: false });

  it("sends REJECT_FIX once on tap", () => {
    const step = run(confirm, [
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0 + 300],
    ]);
    expect(step.effects).toEqual([
      { type: "send", message: { type: "REJECT_FIX", incidentId: "INC-204" } },
    ]);
    expect(step.state.view).toEqual(
      readyView({ open: "reject", cursor: "reject", sent: true }).view,
    );
  });

  it("goes back to the cockpit on scroll or double tap", () => {
    for (const type of ["scroll_up", "scroll_down", "double_tap"] as const) {
      expect(reduce(confirm, { type }, T0)).toEqual({ state: cockpit("reject"), effects: [] });
    }
  });
});

describe("runbook", () => {
  const runbook = (step: number) => readyView({ open: "runbook", cursor: "reject", step });

  it("moves between steps and clamps at both ends", () => {
    expect(reduce(runbook(0), { type: "scroll_down" }, T0).state).toEqual(runbook(1));
    expect(reduce(runbook(2), { type: "scroll_down" }, T0).state).toEqual(runbook(2));
    expect(reduce(runbook(1), { type: "scroll_up" }, T0).state).toEqual(runbook(0));
    expect(reduce(runbook(0), { type: "scroll_up" }, T0).state).toEqual(runbook(0));
  });

  it("checks an unchecked step and unchecks a checked one, leaving the screen as it is", () => {
    expect(reduce(runbook(1), { type: "tap" }, T0)).toEqual({
      state: runbook(1),
      effects: [
        {
          type: "send",
          message: {
            type: "RUNBOOK_STEP_CHECK",
            incidentId: "INC-204",
            stepIndex: 1,
            checked: true,
          },
        },
      ],
    });
    expect(reduce(runbook(0), { type: "tap" }, T0).effects).toEqual([
      {
        type: "send",
        message: {
          type: "RUNBOOK_STEP_CHECK",
          incidentId: "INC-204",
          stepIndex: 0,
          checked: false,
        },
      },
    ]);
  });

  it("returns to the cockpit with its cursor on double tap", () => {
    expect(reduce(runbook(2), { type: "double_tap" }, T0)).toEqual({
      state: cockpit("reject"),
      effects: [],
    });
  });
});

describe("undo window", () => {
  const undo = stateWith(
    { phase: "undo_window", incident: undoWindow, nav: { undoSent: false } },
    T0,
  );
  const UNDO: Effect = { type: "send", message: { type: "UNDO_ACCEPT", incidentId: "INC-204" } };

  it("sends UNDO_ACCEPT on any tap or scroll, once", () => {
    for (const type of ["tap", "double_tap", "scroll_up", "scroll_down"] as const) {
      const step = run(undo, [
        [{ type }, T0],
        [{ type }, T0 + 200],
      ]);
      expect(step.effects).toEqual([UNDO]);
    }
  });

  it("can send again after the server rejected the undo", () => {
    const error: ServerMessage = { type: "ERROR", code: "illegal_command", message: "too late" };
    const step = run(undo, [
      [{ type: "tap" }, T0],
      [{ type: "socket_message", message: error }, T0 + 100],
      [{ type: "tap" }, T0 + 200],
    ]);
    expect(step.effects).toEqual([UNDO, UNDO]);
  });
});

describe("screens without input", () => {
  it("ignores every input while diagnosing, revising and merging", () => {
    for (const view of [
      { phase: "triaging", incident: triaging, nav: null },
      { phase: "tweaking", incident: tweaking, nav: null },
      { phase: "executing", incident: executing, nav: null },
    ] satisfies View[]) {
      const state = stateWith(view, T0);
      for (const type of ["tap", "double_tap", "scroll_up", "scroll_down", "hold_start"] as const) {
        expect(reduce(state, { type }, T0)).toEqual({ state, effects: [] });
      }
    }
  });
});

describe("closed incidents", () => {
  it("send SYNC on tap and stay until the server's STANDBY arrives", () => {
    for (const view of [
      { phase: "resolved", incident: resolved, nav: null },
      { phase: "escalated", incident: escalated, nav: null },
      { phase: "failed", incident: failed, nav: null },
    ] satisfies View[]) {
      const state = stateWith(view, T0);
      expect(reduce(state, { type: "tap" }, T0)).toEqual({ state, effects: [SYNC] });
      expect(reduce(state, { type: "scroll_down" }, T0)).toEqual({ state, effects: [] });
      expect(reduce(state, { type: "socket_message", message: standby }, T0).state.view).toEqual({
        phase: "standby",
        standby,
      });
    }
  });
});

describe("server messages", () => {
  const error: ServerMessage = {
    type: "ERROR",
    code: "illegal_command",
    message: "ACCEPT_FIX is not allowed while tweaking",
  };

  it("shows an ERROR until the next snapshot", () => {
    const shown = reduce(cockpit(), { type: "socket_message", message: error }, T0).state;
    expect(shown.error).toBe("ACCEPT_FIX is not allowed while tweaking");
    expect(shown.view).toEqual(cockpit().view);
    expect(reduce(shown, { type: "socket_message", message: update(ready) }, T0).state.error).toBe(
      null,
    );
  });

  it("clears the ERROR on the next input", () => {
    const shown = reduce(cockpit(), { type: "socket_message", message: error }, T0).state;
    expect(reduce(shown, { type: "scroll_down" }, T0).state.error).toBe(null);
  });

  it("lets the wearer hold again after the server refused an accept", () => {
    const step = run(acceptConfirm({ kind: "sent" }), [
      [{ type: "socket_message", message: error }, T0],
    ]);
    expect(step.state.view).toEqual(acceptConfirm().view);
  });

  it("goes online on a message and keeps the connection as it is on hydration", () => {
    const offline: AppState = { ...initialState(T0), connection: "offline" };
    expect(reduce(offline, { type: "hydrated", message: update(ready) }, T0).state.connection).toBe(
      "offline",
    );
    expect(
      reduce(offline, { type: "socket_message", message: update(ready) }, T0).state.connection,
    ).toBe("online");
  });

  it("keeps the last view when the socket closes", () => {
    const step = reduce(cockpit("reject"), { type: "socket_closed" }, T0);
    expect(step.state).toEqual({ ...cockpit("reject"), connection: "offline" });
  });
});

describe("lifecycle", () => {
  it("hydrates on foreground enter and on foreground exit, and keeps the socket on both", () => {
    for (const type of ["foreground_enter", "foreground_exit"] as const) {
      expect(reduce(cockpit(), { type }, T0)).toEqual({
        state: cockpit(),
        effects: [{ type: "hydrate" }],
      });
    }
  });

  it("disconnects only on exit", () => {
    expect(reduce(cockpit(), { type: "exit" }, T0).effects).toEqual([{ type: "disconnect" }]);
  });
});

describe("nextTickIn", () => {
  it("waits for the next minute on standby, for the clock", () => {
    expect(nextTickIn(stateWith({ phase: "standby", standby }, at(19, 20, 15)))).toBe(45_000);
  });

  it("waits for the next minute on an idle incident screen", () => {
    expect(nextTickIn({ ...cockpit(), now: at(19, 20, 50) })).toBe(10_000);
    expect(
      nextTickIn(stateWith({ phase: "triaging", incident: triaging, nav: null }, at(19, 20, 59))),
    ).toBe(1_000);
  });

  it("ticks every 100 ms while holding and lands exactly on the threshold", () => {
    const holding = { ...acceptConfirm({ kind: "holding", since: T0 }) };
    expect(nextTickIn({ ...holding, now: T0 + 1000 })).toBe(100);
    expect(nextTickIn({ ...holding, now: T0 + 1950 })).toBe(50);
    expect(nextTickIn({ ...holding, now: T0 + 2000 })).toBe(0);
  });

  it("ticks every 100 ms during the undo countdown and stops at the deadline", () => {
    const undo = (now: number) =>
      stateWith({ phase: "undo_window", incident: undoWindow, nav: { undoSent: false } }, now);
    expect(nextTickIn(undo(undoWindow.undoDeadline - 3000))).toBe(100);
    expect(nextTickIn(undo(undoWindow.undoDeadline - 30))).toBe(30);
    expect(nextTickIn(undo(undoWindow.undoDeadline))).toBe(57_000);
  });
});

describe("voice tweak", () => {
  const MIC_START: Effect = { type: "mic_start" };
  const MIC_STOP: Effect = { type: "mic_stop" };
  const SEND_VOICE: Effect = { type: "send_voice", incidentId: "INC-204" };
  const voiceView = (voice: Voice, cursor: ReadyNav["cursor"] = "accept") =>
    readyView({ open: "voice", cursor, voice });
  const recording = (since = T0, level = 0) => voiceView({ kind: "recording", since, level });
  const back = (hint: string, cursor: ReadyNav["cursor"] = "accept") =>
    readyView({ open: "cockpit", cursor, hint }).view;

  it("starts recording at once on a hold on the cockpit and shows the voice screen", () => {
    const step = reduce(cockpit(), { type: "hold_start" }, T0);
    expect(step.effects).toEqual([MIC_START]);
    expect(step.state.view).toEqual(recording().view);
  });

  it("stops and sends exactly once when released after 1.2 s", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "audio_level", level: 0.6 }, T0 + 100],
      [{ type: "tick" }, T0 + 1100],
      [{ type: "hold_end" }, T0 + 1200],
      [{ type: "tick" }, T0 + 1300],
      [{ type: "hold_end" }, T0 + 1400],
      [{ type: "tap" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([MIC_START, MIC_STOP, SEND_VOICE]);
    expect(step.state.view).toEqual(
      voiceView({ kind: "sending", since: T0 + 1200, heldMs: 1200 }).view,
    );
  });

  it("treats a release after 0.3 s as a slip: stops, sends nothing, says so on the cockpit", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 300],
    ]);
    expect(step.effects).toEqual([MIC_START, MIC_STOP]);
    expect(step.state.view).toEqual(back("Too short · hold the ring while you speak"));
  });

  it("stops by itself at 10 s and sends once; the later release sends nothing", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 9_999],
      [{ type: "tick" }, T0 + 10_000],
      [{ type: "hold_end" }, T0 + 12_000],
    ]);
    expect(step.effects).toEqual([MIC_START, MIC_STOP, SEND_VOICE]);
    expect(step.state.view).toEqual(
      voiceView({ kind: "sending", since: T0 + 10_000, heldMs: 10_000 }).view,
    );
  });

  it("stops without sending when a snapshot for another phase arrives while recording", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_message", message: update(undoWindow) }, T0 + 800],
      [{ type: "hold_end" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([
      MIC_START,
      MIC_STOP,
      { type: "persist", message: update(undoWindow) },
    ]);
    expect(step.state.view.phase).toBe("undo_window");
  });

  it("keeps recording through a newer snapshot of the same ready incident", () => {
    const newer = update({ ...ready, errorRateSeries: [1, 2] });
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_message", message: newer }, T0 + 500],
      [{ type: "hold_end" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([
      MIC_START,
      { type: "persist", message: newer },
      MIC_STOP,
      SEND_VOICE,
    ]);
  });

  it("stops without sending when the socket drops while recording", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_closed" }, T0 + 700],
      [{ type: "hold_end" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([MIC_START, MIC_STOP]);
    expect(step.state.view).toEqual(back("Connection lost · nothing sent"));
  });

  it("stops on exit and on a cancelling double tap", () => {
    expect(reduce(recording(), { type: "exit" }, T0 + 500).effects).toEqual([
      MIC_STOP,
      { type: "disconnect" },
    ]);
    const cancelled = reduce(recording(), { type: "double_tap" }, T0 + 900);
    expect(cancelled.effects).toEqual([MIC_STOP]);
    expect(cancelled.state.view).toEqual(back("Voice tweak cancelled · nothing sent"));
  });

  it("never leaves the microphone open after the voice screen, whatever the path", () => {
    const paths: [AppEvent, number][][] = [
      [[{ type: "hold_end" }, T0 + 1200]],
      [[{ type: "hold_end" }, T0 + 100]],
      [[{ type: "tap" }, T0 + 1200]],
      [[{ type: "double_tap" }, T0 + 1200]],
      [[{ type: "tick" }, T0 + 10_000]],
      [[{ type: "socket_message", message: update(tweaking) }, T0 + 600]],
      [[{ type: "socket_message", message: standby }, T0 + 600]],
      [[{ type: "socket_closed" }, T0 + 600]],
      [[{ type: "exit" }, T0 + 600]],
    ];
    for (const events of paths) {
      const step = run(recording(), events);
      expect(step.effects.filter((e) => e.type === "mic_stop")).toHaveLength(1);
      expect(step.effects.filter((e) => e.type === "mic_start")).toHaveLength(0);
      expect(micOpen(step.state.view)).toBe(false);
    }
  });

  it("puts the input level on the screen only while recording", () => {
    expect(reduce(recording(), { type: "audio_level", level: 0.42 }, T0 + 100).state.view).toEqual(
      recording(T0, 0.42).view,
    );
    const idle = voiceView({ kind: "idle" }, "voice");
    expect(reduce(idle, { type: "audio_level", level: 0.42 }, T0).state).toEqual(idle);
  });

  it("records from the idle voice screen and goes back on double tap", () => {
    const idle = voiceView({ kind: "idle" }, "voice");
    const step = run(idle, [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([MIC_START, MIC_STOP, SEND_VOICE]);
    expect(reduce(idle, { type: "double_tap" }, T0).state).toEqual(cockpit("voice"));
  });

  it("returns to the cockpit with a hint when no answer comes within 8 s", () => {
    const sending = voiceView({ kind: "sending", since: T0, heldMs: 1500 });
    expect(reduce(sending, { type: "tick" }, T0 + 7_999).state.view).toEqual(sending.view);
    const step = reduce(sending, { type: "tick" }, T0 + 8_000);
    expect(step.effects).toEqual([]);
    expect(step.state.view).toEqual(back("No answer from the server · hold and speak again"));
  });

  it("shows the server's ERROR on the cockpit when the words were not caught", () => {
    const sending = voiceView({ kind: "sending", since: T0, heldMs: 1500 });
    const error: ServerMessage = {
      type: "ERROR",
      code: "not_understood",
      message: "Didn't catch that. Hold and speak again.",
    };
    const step = reduce(sending, { type: "socket_message", message: error }, T0 + 900);
    expect(step.state.view).toEqual(cockpit().view);
    expect(step.state.error).toBe("Didn't catch that. Hold and speak again.");
  });

  it("goes to the revising screen when the tweaking snapshot arrives", () => {
    const sending = voiceView({ kind: "sending", since: T0, heldMs: 1500 });
    const step = reduce(sending, { type: "socket_message", message: update(tweaking) }, T0 + 900);
    expect(step.state.view.phase).toBe("tweaking");
    expect(step.effects).toEqual([{ type: "persist", message: update(tweaking) }]);
  });

  it("clears the cockpit hint on the next input", () => {
    const hinted = readyView({ open: "cockpit", cursor: "accept", hint: "Too short" });
    expect(reduce(hinted, { type: "scroll_down" }, T0).state.view).toEqual(cockpit("voice").view);
  });

  it("leaves the accept-confirm hold alone: its hold is the 2 s accept, never voice", () => {
    const step = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "audio_level", level: 0.5 }, T0 + 100],
      [{ type: "tick" }, T0 + 2000],
      [{ type: "hold_end" }, T0 + 2300],
      [{ type: "tick" }, T0 + 12_000],
    ]);
    expect(step.effects).toEqual([ACCEPT]);
    const early = run(acceptConfirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1200],
    ]);
    expect(early.effects).toEqual([]);
    expect(early.state.view).toEqual(acceptConfirm({ kind: "released_early" }).view);
  });

  it("ticks every 100 ms while recording, exactly at the 10 s stop, and at the 8 s timeout", () => {
    expect(nextTickIn({ ...recording(), now: T0 + 1000 })).toBe(100);
    expect(nextTickIn({ ...recording(), now: T0 + 9_950 })).toBe(50);
    const sending = voiceView({ kind: "sending", since: T0, heldMs: 1500 });
    expect(nextTickIn({ ...sending, now: T0 + 1000 })).toBe(7000);
  });
});

describe("PR detail", () => {
  const pr = (line: number) => readyView({ open: "pr", cursor: "accept", line }, readyWithDetail);
  const confirm = readyView(
    { open: "accept", cursor: "accept", hold: { kind: "idle" } },
    readyWithDetail,
  );

  it("opens from the accept confirm on double tap at the first line", () => {
    expect(reduce(confirm, { type: "double_tap" }, T0)).toEqual({ state: pr(0), effects: [] });
  });

  it("goes back to the cockpit on double tap when the PR has no detail", () => {
    expect(reduce(acceptConfirm(), { type: "double_tap" }, T0).state).toEqual(cockpit("accept"));
  });

  it("does not open once the accept went out", () => {
    const sent = readyView(
      { open: "accept", cursor: "accept", hold: { kind: "sent" } },
      readyWithDetail,
    );
    expect(reduce(sent, { type: "double_tap" }, T0).state).toEqual(
      readyView({ open: "cockpit", cursor: "accept" }, readyWithDetail),
    );
  });

  it("scrolls four lines a page and stops with the last six lines shown", () => {
    expect(reduce(pr(0), { type: "scroll_down" }, T0).state).toEqual(pr(4));
    expect(reduce(pr(4), { type: "scroll_down" }, T0).state).toEqual(pr(7));
    expect(reduce(pr(7), { type: "scroll_down" }, T0).state).toEqual(pr(7));
    expect(reduce(pr(7), { type: "scroll_up" }, T0).state).toEqual(pr(3));
    expect(reduce(pr(3), { type: "scroll_up" }, T0).state).toEqual(pr(0));
  });

  it("returns to an idle accept confirm on tap or double tap and ignores holds", () => {
    expect(reduce(pr(4), { type: "tap" }, T0).state).toEqual(confirm);
    expect(reduce(pr(4), { type: "double_tap" }, T0).state).toEqual(confirm);
    expect(reduce(pr(4), { type: "hold_start" }, T0)).toEqual({ state: pr(4), effects: [] });
  });

  it("falls back to the accept confirm when a snapshot drops the detail", () => {
    const next = reduce(pr(4), { type: "socket_message", message: update(ready) }, T0).state;
    expect(next.view.phase === "ready" && next.view.nav).toEqual({
      open: "accept",
      cursor: "accept",
      hold: { kind: "idle" },
    });
  });
});
