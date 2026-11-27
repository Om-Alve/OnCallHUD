import { describe, expect, it } from "vitest";
import { textContents } from "./page";
import { reduce, render } from "./reduce";
import type { AppEvent, AppState, Effect } from "./state";
import { board, FIX, incident, NOW, onCard, SHA, stages } from "./test-fixtures";
import type { CardNav } from "./view";

const T0 = NOW;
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
const cockpit = (b = one, cursor: CardNav["cursor"] = "fix") =>
  onCard(b, { open: "cockpit", cursor });
const confirm = (
  b = one,
  proposal: "fix" | "revert" | "rollback" = "fix",
  headSha: string = SHA.fix,
  hold: Extract<CardNav, { open: "accept" }>["hold"] = { kind: "idle" },
) => onCard(b, { open: "accept", cursor: proposal, proposal, headSha, hold });

describe("the cockpit with one proposal", () => {
  it("opens the accept confirm for the fix at the head it shows, sending nothing", () => {
    expect(reduce(cockpit(), { type: "tap" }, T0)).toEqual({ state: confirm(), effects: [] });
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

  it("sends nothing when the ring is released at 1.9 s, and says so", () => {
    const step = run(confirm(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1900],
      [{ type: "tick" }, T0 + 2500],
    ]);
    expect(step.effects).toEqual([]);
    expect(hintOf(step.state)).toMatch(/^Released early · nothing sent/);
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
});

describe("reject", () => {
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
