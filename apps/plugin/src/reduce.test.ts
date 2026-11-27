import { describe, expect, it } from "vitest";
import { textContents } from "./page";
import { nextTickIn, reduce, render } from "./reduce";
import { type AppEvent, type AppState, type Effect, initialState } from "./state";
import {
  board,
  FIX,
  FIX_WITH_DETAIL,
  focusOn,
  incident,
  NOW,
  OTHERS,
  onCard,
  REVERT,
  ROLLBACK,
  SHA,
  STANDBY,
  stages,
  stateWith,
} from "./test-fixtures";
import { type CardNav, initialLens, micOpen } from "./view";

const T0 = NOW;
const SYNC: Effect = { type: "send", message: { type: "SYNC" } };
const accept = (proposal: "fix" | "revert" | "rollback", headSha: string): Effect => ({
  type: "send",
  message: { type: "ACCEPT", incidentId: "INC-212", proposal, headSha },
});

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

const screenOf = (state: AppState) => render(state).screen;
const hintOf = (state: AppState) => textContents(render(state)).at(-1) ?? "";
const navOf = (state: AppState) => {
  const card = state.lens.focus;
  return card !== null && card.phase !== "closed" ? card.nav : undefined;
};

const one = board([incident(stages.ready)]);
const two = board([incident(stages.readyTwo)]);
const regressed = board([incident(stages.regressed)]);
const cockpit = (b = one, cursor: CardNav["cursor"] = "fix") =>
  onCard(b, { open: "cockpit", cursor });
const confirm = (
  b = one,
  proposal: "fix" | "revert" | "rollback" = "fix",
  headSha: string = SHA.fix,
  hold: Extract<CardNav, { open: "accept" }>["hold"] = { kind: "idle" },
) => onCard(b, { open: "accept", cursor: proposal, proposal, headSha, hold });

describe("standby", () => {
  const online = stateWith(initialLens, STANDBY);

  it("sends SYNC on tap and exits on double tap", () => {
    expect(reduce(online, { type: "tap" }, T0)).toEqual({ state: online, effects: [SYNC] });
    expect(reduce(online, { type: "double_tap" }, T0).effects).toEqual([{ type: "exit" }]);
  });
});

describe("the inbox", () => {
  const busy = board([incident(stages.readyTwo), OTHERS.billing, OTHERS.cart, OTHERS.search]);
  const inbox = stateWith(initialLens, busy);

  it("moves the cursor by row and stops at both ends", () => {
    const down = run(inbox, [
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
    ]);
    expect(down.state.lens.inboxCursor).toBe("INC-210");
    const bottom = run(down.state, [
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
    ]);
    expect(bottom.state.lens.inboxCursor).toBe("INC-216");
    const top = run(inbox, [[{ type: "scroll_up" }, T0]]);
    expect(top.state.lens.inboxCursor).toBe("INC-212");
    expect(down.effects).toEqual([]);
  });

  it("opens the card under the cursor on tap, fresh", () => {
    const step = run(inbox, [
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
    ]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(textContents(render(step.state))[0]).toMatch(/^\[P1\] billing-worker · INC-213/);
    expect(navOf(step.state)).toEqual({ open: "cockpit", cursor: "fix" });
    expect(step.effects).toEqual([]);
  });

  it("ignores double tap and holds", () => {
    for (const type of ["double_tap", "hold_start", "hold_end"] as const) {
      const step = reduce(inbox, { type }, T0);
      expect(step.effects).toEqual([]);
      expect(screenOf(step.state)).toBe("inbox");
    }
  });
});

describe("the cockpit with one proposal", () => {
  it("moves the cursor over ACCEPT, VOICE, REJECT and RUNBOOK and clamps at both ends", () => {
    const cursors = run(cockpit(), [
      [{ type: "scroll_up" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
    ]);
    expect(navOf(cursors.state)).toEqual({ open: "cockpit", cursor: "runbook" });
  });

  it("opens the accept confirm for the fix at the head it shows, sending nothing", () => {
    expect(reduce(cockpit(), { type: "tap" }, T0)).toEqual({ state: confirm(), effects: [] });
  });

  it("opens the voice screen, the reject confirm and the runbook from the menu", () => {
    const open = (cursor: CardNav["cursor"]) =>
      navOf(reduce(cockpit(one, cursor), { type: "tap" }, T0).state);
    expect(open("voice")).toEqual({ open: "voice", cursor: "voice", voice: { kind: "idle" } });
    expect(open("reject")).toEqual({ open: "reject", cursor: "reject", sent: false });
    expect(open("runbook")).toEqual({ open: "runbook", cursor: "runbook", step: 0 });
  });

  it("goes to the inbox on double tap, with the inbox cursor on this incident", () => {
    const withOthers = board([incident(stages.ready), OTHERS.billing]);
    const step = reduce(cockpit(withOthers, "reject"), { type: "double_tap" }, T0);
    expect(step.state.lens.focus).toBe(null);
    expect(step.state.lens.inboxCursor).toBe("INC-212");
    expect(screenOf(step.state)).toBe("inbox");
    expect(step.effects).toEqual([]);
  });

  it("stays in the inbox after a double tap even when this is the only incident", () => {
    const step = run(cockpit(), [
      [{ type: "double_tap" }, T0],
      [{ type: "socket_message", message: one }, T0 + 1],
    ]);
    expect(screenOf(step.state)).toBe("inbox");
  });

  it("starts recording on a hold", () => {
    const step = reduce(cockpit(), { type: "hold_start" }, T0);
    expect(micOpen(step.state.lens)).toBe(true);
    expect(step.effects).toEqual([{ type: "mic_start" }]);
  });
});

describe("the cockpit with a fix and a revert", () => {
  it("names both proposals on the menu and accepts the revert on its own confirm", () => {
    const step = run(cockpit(two), [
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "tick" }, T0 + 2100],
    ]);
    expect(step.effects).toEqual([accept("revert", SHA.revert)]);
  });

  it("shows the revert on the panel while the cursor is on REVERT", () => {
    const texts = textContents(render(cockpit(two, "revert")));
    expect(texts[5]).toBe("Revert #42 · 17/17 √\nRevert 3f2a1c9 Add\nfirst-item promotion");
    expect(texts[6]).toBe("     FIX   ▶ REVERT        VOICE        REJECT        RUNBOOK");
  });

  it("refuses a proposal the protocol does not accept, and says why in its words", () => {
    const retesting = board([OTHERS.cart]);
    const state = onCard(retesting, { open: "cockpit", cursor: "fix" });
    expect(hintOf(state)).toMatch(/^▲ Re-testing: INC-207 merged first {2,}19:20 {3}WS √$/);
    const step = reduce(state, { type: "tap" }, T0);
    expect(step.effects).toEqual([]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^× Re-testing: INC-207 merged first /);
    const revert = reduce(
      onCard(retesting, { open: "cockpit", cursor: "revert" }),
      { type: "tap" },
      T0,
    );
    expect(hintOf(revert.state)).toMatch(/^× Still preparing and testing /);
  });

  it("drops a refusal once the card changes, so a passed re-test does not still read as re-testing", () => {
    const retesting = incident({
      ...stages.readyTwo,
      fix: { status: "retesting", proposal: FIX, mergedBy: "INC-207" },
    });
    // The card as the server sent it, in lens glyphs, like every card the lens shows.
    const shown = reduce(
      onCard(board([retesting]), { open: "cockpit", cursor: "fix" }),
      { type: "socket_message", message: board([retesting]) },
      T0,
    );
    const refused = reduce(shown.state, { type: "tap" }, T0);
    expect(hintOf(refused.state)).toMatch(/^× Re-testing: INC-207 merged first /);
    const unrelated = reduce(
      refused.state,
      { type: "socket_message", message: board([{ ...retesting, errorRateSeries: [1, 2] }]) },
      T0 + 1000,
    );
    expect(hintOf(unrelated.state)).toMatch(/^× Re-testing: INC-207 merged first /);
    const retested = reduce(
      unrelated.state,
      { type: "socket_message", message: board([incident(stages.readyTwo)]) },
      T0 + 2000,
    );
    expect(textContents(render(retested.state))[5]).toMatch(/^Fix #41 · 18\/18 √/);
    expect(hintOf(retested.state)).toMatch(/^HOLD speak · TAP open · 2×TAP inbox /);
  });

  it("says why voice cannot start while the fix is being revised", () => {
    const revising = board([
      incident({
        ...stages.readyTwo,
        fix: { status: "revising", proposal: FIX, instruction: "Also log it", via: "voice" },
      }),
    ]);
    const step = reduce(
      onCard(revising, { open: "cockpit", cursor: "revert" }),
      { type: "hold_start" },
      T0,
    );
    expect(micOpen(step.state.lens)).toBe(false);
    expect(hintOf(step.state)).toMatch(/^× The fix is being revised /);
  });

  it("offers no voice on a revert alone", () => {
    const revertOnly = board([
      incident({
        phase: "ready",
        rootCause: "Empty cart reaches firstItemPromotion",
        revert: { status: "tested", commit: { sha: SHA.suspect, subject: "x" }, proposal: REVERT },
      }),
    ]);
    const state = onCard(revertOnly);
    expect(textContents(render(state))[6]).toBe("▶ REVERT             REJECT             RUNBOOK");
    expect(reduce(state, { type: "hold_start" }, T0).effects).toEqual([]);
  });
});

describe("the accept confirm", () => {
  it("sends ACCEPT with the proposal and head once, on the tick that reaches 2 s", () => {
    const held = run(confirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 1999],
    ]);
    expect(held.effects).toEqual([]);
    const fired = run(held.state, [
      [{ type: "tick" }, T0 + 2000],
      [{ type: "tick" }, T0 + 2100],
      [{ type: "hold_end" }, T0 + 2300],
    ]);
    expect(fired.effects).toEqual([accept("fix", SHA.fix)]);
    expect(navOf(fired.state)).toMatchObject({ open: "accept", hold: { kind: "sent" } });
  });

  it("sends ACCEPT on a release after 2 s that no tick caught first", () => {
    const step = run(confirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 1800],
      [{ type: "hold_end" }, T0 + 2050],
      [{ type: "tick" }, T0 + 2100],
    ]);
    expect(step.effects).toEqual([accept("fix", SHA.fix)]);
  });

  it("sends nothing when the ring is released at 1.9 s, and says so", () => {
    const step = run(confirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1900],
      [{ type: "tick" }, T0 + 2500],
    ]);
    expect(step.effects).toEqual([]);
    expect(hintOf(step.state)).toMatch(/^Released early · nothing sent/);
  });

  it("schedules the tick at the threshold exactly", () => {
    const holding = confirm(one, "fix", SHA.fix, { kind: "holding", since: T0 - 1950 });
    expect(nextTickIn(holding)).toBe(50);
  });

  it("goes back on tap or scroll and opens the PR on double tap when the PR carries it", () => {
    expect(navOf(reduce(confirm(), { type: "tap" }, T0).state)).toEqual({
      open: "cockpit",
      cursor: "fix",
    });
    const detailed = board([
      incident({ ...stages.ready, fix: { status: "tested", proposal: FIX_WITH_DETAIL } }),
    ]);
    expect(navOf(reduce(confirm(detailed), { type: "double_tap" }, T0).state)).toEqual({
      open: "pr",
      cursor: "fix",
      proposal: "fix",
      headSha: SHA.fix,
      line: 0,
    });
  });

  it("cancels a hold and returns to the cockpit with the reason when a re-test starts", () => {
    const moved = board([
      incident({
        ...stages.ready,
        fix: { status: "retesting", proposal: FIX, mergedBy: "INC-207" },
      }),
    ]);
    const step = run(confirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "socket_message", message: moved }, T0 + 1000],
      [{ type: "tick" }, T0 + 2100],
      [{ type: "hold_end" }, T0 + 2300],
    ]);
    expect(step.effects.filter((e) => e.type === "send")).toEqual([]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^× Re-testing: INC-207 merged first /);
  });

  it("closes when the PR head moves under it, so a hold never sends a head it did not show", () => {
    const revised = board([
      incident({
        ...stages.ready,
        fix: {
          status: "tested",
          proposal: { ...FIX, pullRequest: { ...FIX.pullRequest, headSha: SHA.fixRevised } },
        },
      }),
    ]);
    const step = reduce(confirm(), { type: "socket_message", message: revised }, T0);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^× The PR changed since the lens showed it /);
  });

  it("shows the hold again after the server refuses it", () => {
    const sent = confirm(one, "fix", SHA.fix, { kind: "sent" });
    const refused = reduce(
      sent,
      {
        type: "socket_message",
        message: { type: "ERROR", code: "not_acceptable", message: "No", incidentId: "INC-212" },
      },
      T0,
    );
    expect(navOf(refused.state)).toMatchObject({ hold: { kind: "idle" } });
    expect(hintOf(refused.state)).toMatch(/^× No /);
  });
});

describe("a regression", () => {
  it("accepts the rollback through the same confirm and hold", () => {
    const step = run(onCard(regressed), [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "tick" }, T0 + 2100],
    ]);
    expect(screenOf(step.state)).toBe("accept_confirm");
    expect(step.effects).toEqual([accept("rollback", ROLLBACK.pullRequest.headSha)]);
  });

  it("does nothing on a hold: the rollback is not revised", () => {
    const step = reduce(onCard(regressed), { type: "hold_start" }, T0);
    expect(step.effects).toEqual([]);
    expect(screenOf(step.state)).toBe("regressed");
  });

  it("keeps the merge with one REJECT from the keep confirm", () => {
    const step = run(onCard(regressed), [
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0],
    ]);
    expect(screenOf(step.state)).toBe("keep_confirm");
    expect(step.effects).toEqual([
      { type: "send", message: { type: "REJECT", incidentId: "INC-212" } },
    ]);
  });

  it("goes to the inbox on double tap", () => {
    expect(reduce(onCard(regressed), { type: "double_tap" }, T0).state.lens.focus).toBe(null);
  });
});

describe("reject", () => {
  it("sends one REJECT for the incident, then waits", () => {
    const step = run(cockpit(two, "reject"), [
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0],
    ]);
    expect(step.effects).toEqual([
      { type: "send", message: { type: "REJECT", incidentId: "INC-212" } },
    ]);
  });

  it("goes back on scroll or double tap without sending", () => {
    for (const type of ["scroll_up", "scroll_down", "double_tap"] as const) {
      const step = run(cockpit(two, "reject"), [
        [{ type: "tap" }, T0],
        [{ type }, T0],
      ]);
      expect(step.effects).toEqual([]);
      expect(screenOf(step.state)).toBe("cockpit");
    }
  });
});

describe("the runbook", () => {
  it("checks the step under the cursor and returns to the cockpit cursor on double tap", () => {
    const step = run(cockpit(one, "runbook"), [
      [{ type: "tap" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "double_tap" }, T0],
    ]);
    expect(step.effects).toEqual([
      {
        type: "send",
        message: { type: "RUNBOOK_STEP_CHECK", incidentId: "INC-212", stepIndex: 1, checked: true },
      },
    ]);
    expect(navOf(step.state)).toEqual({ open: "cockpit", cursor: "runbook" });
  });
});

describe("voice", () => {
  it("records while held and sends the take for this incident once on release", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
    ]);
    expect(step.effects).toEqual([
      { type: "mic_start" },
      { type: "mic_stop" },
      { type: "send_voice", incidentId: "INC-212" },
    ]);
    expect(screenOf(step.state)).toBe("voice");
  });

  it("returns to the cockpit once the board shows the fix revising", () => {
    const revising = board([
      incident({
        ...stages.ready,
        fix: { status: "revising", proposal: FIX, instruction: "Also log it", via: "voice" },
      }),
    ]);
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
      [{ type: "socket_message", message: revising }, T0 + 3000],
    ]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(textContents(render(step.state))[5]).toBe('PR #41 · revising…\n"Also log it"');
  });

  it("drops a slip under 0.4 s and says so", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 200],
    ]);
    expect(step.effects).toEqual([{ type: "mic_start" }, { type: "mic_stop" }]);
    expect(hintOf(step.state)).toMatch(/^Too short/);
  });
});

describe("the undo bar", () => {
  const undo = board([incident({ ...stages.undo_window, undoDeadline: T0 + 3000 })]);

  it("sends UNDO_ACCEPT once on tap, scroll or double tap, and ignores holds", () => {
    expect(reduce(onCard(undo), { type: "hold_start" }, T0).effects).toEqual([]);
    for (const type of ["tap", "scroll_up", "scroll_down", "double_tap"] as const) {
      const step = run(onCard(undo), [
        [{ type }, T0],
        [{ type }, T0 + 10],
      ]);
      expect(step.effects).toEqual([
        { type: "send", message: { type: "UNDO_ACCEPT", incidentId: "INC-212" } },
      ]);
    }
  });

  it("ticks a frame at a time while the window lasts", () => {
    expect(nextTickIn(onCard(undo))).toBe(100);
  });
});

describe("passive cards", () => {
  it("go to the inbox on tap or double tap and ignore the rest", () => {
    for (const stage of [stages.queued, stages.diagnosing, stages.merging, stages.watching]) {
      const state = onCard(board([incident(stage), OTHERS.billing]));
      for (const type of ["tap", "double_tap"] as const) {
        expect(screenOf(reduce(state, { type }, T0).state)).toBe("inbox");
      }
      for (const type of ["scroll_up", "scroll_down", "hold_start", "hold_end"] as const) {
        expect(reduce(state, { type }, T0)).toEqual({ state, effects: [] });
      }
    }
  });

  it("tick once a second while a watch counts down", () => {
    const state = { ...onCard(board([incident(stages.watching)])), now: T0 + 250 };
    expect(nextTickIn(state)).toBe(750);
  });
});

describe("an ERROR", () => {
  it("is ignored on another incident's card", () => {
    const state = cockpit(board([incident(stages.ready), OTHERS.billing]));
    const step = reduce(
      state,
      {
        type: "socket_message",
        message: { type: "ERROR", code: "x", message: "Nope", incidentId: "INC-213" },
      },
      T0,
    );
    expect(step.state).toEqual({ ...state, now: T0 });
  });

  it("on the card's incident outlasts boards about other incidents, not a change of the card", () => {
    const shown = board([incident(stages.ready), OTHERS.billing]);
    const refused = run(cockpit(shown), [
      [{ type: "socket_message", message: shown }, T0],
      [
        {
          type: "socket_message",
          message: { type: "ERROR", code: "x", message: "Nope", incidentId: "INC-212" },
        },
        T0,
      ],
      [
        {
          type: "socket_message",
          message: board([incident(stages.ready), { ...OTHERS.billing, errorRateSeries: [7] }]),
        },
        T0 + 1000,
      ],
    ]);
    expect(hintOf(refused.state)).toMatch(/^× Nope /);
    const revising = incident({
      ...stages.ready,
      fix: { status: "revising", proposal: FIX, instruction: "Log it", via: "voice" },
    });
    const changed = reduce(
      refused.state,
      { type: "socket_message", message: board([revising, OTHERS.billing]) },
      T0 + 2000,
    );
    expect(hintOf(changed.state)).not.toMatch(/Nope/);
  });

  it("without an incident shows on any screen until the next input", () => {
    const step = run(stateWith(initialLens, STANDBY), [
      [{ type: "socket_message", message: { type: "ERROR", code: "x", message: "Nope" } }, T0],
    ]);
    expect(hintOf(step.state)).toMatch(/^× Nope /);
    expect(hintOf(reduce(step.state, { type: "scroll_down" }, T0).state)).toMatch(/^TAP sync/);
  });
});

describe("before any board", () => {
  it("shows the connecting standby", () => {
    expect(screenOf(initialState(T0))).toBe("standby");
  });

  it("keeps a focus on another incident's card when a board arrives", () => {
    const state = stateWith(focusOn(incident(stages.ready)), one);
    expect(screenOf(state)).toBe("cockpit");
  });
});
