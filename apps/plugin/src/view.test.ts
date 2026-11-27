import { describe, expect, it } from "vitest";
import { textContents } from "./page";
import { reduce, render } from "./reduce";
import type { AppEvent, AppState, Effect } from "./state";
import {
  board,
  closed,
  incident,
  NOW,
  OTHERS,
  onCard,
  SHA,
  STANDBY,
  stages,
  stateWith,
} from "./test-fixtures";
import { initialLens } from "./view";

const T0 = NOW;

function run(state: AppState, events: AppEvent[]) {
  const effects: Effect[] = [];
  let s = state;
  let now = T0;
  for (const event of events) {
    const step = reduce(s, event, now);
    s = step.state;
    effects.push(...step.effects);
    now += 10;
  }
  return { state: s, effects };
}

const message = (b: ReturnType<typeof board>): AppEvent => ({ type: "socket_message", message: b });
const screenOf = (state: AppState) => render(state).screen;
const titleOf = (state: AppState) => textContents(render(state))[0] ?? "";

const diagnosing = incident(stages.diagnosing);
const ready = incident(stages.ready);

describe("what the lens shows", () => {
  const standby = stateWith(initialLens, STANDBY);

  it("brings up the card of an alert on an empty board", () => {
    const step = run(standby, [message(board([diagnosing]))]);
    expect(screenOf(step.state)).toBe("diagnosing");
    expect(titleOf(step.state)).toBe("[P1] SENTRY ALERT · checkout-api");
  });

  it("shows the inbox when two or more open at once", () => {
    const step = run(standby, [message(board([diagnosing, OTHERS.search]))]);
    expect(screenOf(step.state)).toBe("inbox");
    expect(titleOf(step.state)).toBe("INBOX · 2 OPEN");
  });

  it("follows the focused incident's own changes", () => {
    const step = run(standby, [message(board([diagnosing])), message(board([ready]))]);
    expect(screenOf(step.state)).toBe("cockpit");
  });

  it("goes back to standby when nothing is open", () => {
    const step = run(stateWith(initialLens, board([OTHERS.search, OTHERS.billing])), [
      message(STANDBY),
    ]);
    expect(screenOf(step.state)).toBe("standby");
  });
});

describe("a new alert", () => {
  it("never takes the screen: a hold in progress completes and the title gains a count", () => {
    const confirm = onCard(board([ready]), {
      open: "accept",
      cursor: "fix",
      proposal: "fix",
      headSha: SHA.fix,
      hold: { kind: "idle" },
    });
    const holding = reduce(confirm, { type: "hold_start" }, T0).state;
    const arrived = reduce(holding, message(board([ready, OTHERS.search])), T0 + 500);
    expect(screenOf(arrived.state)).toBe("accept_confirm");
    expect(titleOf(arrived.state)).toMatch(/^CONFIRM MERGE · PR #41 · checkout-api {2,}\+1 NEW$/);
    const fired = reduce(arrived.state, { type: "tick" }, T0 + 2000);
    expect(fired.effects).toEqual([
      {
        type: "send",
        message: { type: "ACCEPT", incidentId: "INC-212", proposal: "fix", headSha: SHA.fix },
      },
    ]);
  });

  it("leaves the undo bar and a recording where they are", () => {
    const undo = onCard(board([incident({ ...stages.undo_window, undoDeadline: T0 + 3000 })]));
    const step = reduce(undo, message(board([incident(stages.undo_window), OTHERS.search])), T0);
    expect(screenOf(step.state)).toBe("undo");
    const recording = reduce(onCard(board([ready])), { type: "hold_start" }, T0).state;
    const after = reduce(recording, message(board([ready, OTHERS.search])), T0 + 300);
    expect(screenOf(after.state)).toBe("voice");
    expect(after.effects.map((e) => e.type)).toEqual(["persist"]);
  });

  it("loses NEW once the other incidents have been on the inbox screen", () => {
    const two = board([ready, OTHERS.search]);
    const card = run(onCard(board([ready])), [message(two)]).state;
    expect(titleOf(card)).toMatch(/^\[P1\] checkout-api · INC-212 {2,}\+1 NEW · search-api$/);
    const back = run(card, [{ type: "double_tap" }, { type: "tap" }]).state;
    expect(screenOf(back)).toBe("cockpit");
    expect(titleOf(back)).toMatch(/^\[P1\] checkout-api · INC-212 {2,}\+1$/);
  });
});

describe("the inbox cursor", () => {
  const rows = [OTHERS.billing, OTHERS.cart, OTHERS.search];

  it("stays on its incident when a row is inserted above it", () => {
    const inbox = run(stateWith(initialLens, board(rows)), [{ type: "scroll_down" }]).state;
    expect(inbox.lens.inboxCursor).toBe("INC-210");
    const after = run(inbox, [message(board([incident(stages.regressed), ...rows]))]).state;
    expect(after.lens.inboxCursor).toBe("INC-210");
    const shown = render(after).containers.filter((c) => c.name.startsWith("row"));
    expect(shown.map((c) => (c.kind === "text" ? c.content.slice(0, 16) : ""))).toEqual([
      "     P1  INC-212",
      "     P1  INC-213",
      "▶ P1  INC-210 · ",
    ]);
  });

  it("moves to the row now at its position when its incident closes", () => {
    const inbox = run(stateWith(initialLens, board(rows)), [{ type: "scroll_down" }]).state;
    const after = run(inbox, [message(board([OTHERS.billing, OTHERS.search]))]).state;
    expect(after.lens.inboxCursor).toBe("INC-216");
  });

  it("scrolls the window with the cursor past three rows", () => {
    const many = ["INC-301", "INC-302", "INC-303", "INC-304", "INC-305", "INC-306", "INC-307"].map(
      (incidentId) => incident(stages.queued, { incidentId }),
    );
    const bottom = run(stateWith(initialLens, board(many)), Array(6).fill({ type: "scroll_down" }));
    expect(bottom.state.lens.inboxCursor).toBe("INC-307");
    const rows = textContents(render(bottom.state)).slice(3, -1);
    expect(rows.map((row) => row.slice(0, 16))).toEqual([
      "     P1  INC-305",
      "     P1  INC-306",
      "▶ P1  INC-307 · ",
    ]);
    expect([...bottom.state.lens.seen].sort()).toEqual(many.map((i) => i.incidentId));
  });
});

describe("a closed card", () => {
  const resolvedBoard = board([OTHERS.billing], { recent: [closed(stages.resolved)] });

  it("stays on the lens, drawn from recent, until a tap", () => {
    const card = run(onCard(board([incident(stages.watching), OTHERS.billing])), [
      message(resolvedBoard),
      message(board([OTHERS.billing, OTHERS.search], { recent: [closed(stages.resolved)] })),
    ]).state;
    expect(screenOf(card)).toBe("resolved");
    expect(textContents(render(card))[3]).toBe(
      "√ Fix PR #41 merged · no errors for 5 min\nResolved at 19:24",
    );
    expect(screenOf(run(card, [{ type: "tap" }]).state)).toBe("inbox");
  });

  it("goes to standby on a tap when nothing else is open", () => {
    const card = run(onCard(board([incident(stages.ready)])), [
      message(board([], { recent: [closed(stages.rejected)] })),
    ]).state;
    expect(screenOf(card)).toBe("escalated");
    expect(screenOf(run(card, [{ type: "tap" }]).state)).toBe("standby");
  });

  it("is dropped when the server no longer knows the incident at all", () => {
    const step = run(onCard(board([incident(stages.ready), OTHERS.billing])), [
      message(board([OTHERS.billing, OTHERS.search])),
    ]);
    expect(screenOf(step.state)).toBe("inbox");
  });
});

describe("leaving a card", () => {
  it("discards its sub-screen state; returning opens it fresh", () => {
    const two = board([incident(stages.readyTwo), OTHERS.search]);
    const step = run(onCard(two), [
      { type: "scroll_down" },
      { type: "double_tap" },
      { type: "tap" },
    ]);
    expect(step.state.lens.focus).toMatchObject({ nav: { open: "cockpit", cursor: "fix" } });
  });
});
