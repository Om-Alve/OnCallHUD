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

describe("a voice tweak", () => {
  const HEARD = "Also log a warning before returning 400";
  const heard = (take: number, transcript = HEARD) => ({
    type: "socket_message" as const,
    message: { type: "TRANSCRIPT" as const, incidentId: "INC-212", take, transcript },
  });
  const voiceOf = (state: AppState) => {
    const nav = navOf(state);
    return nav !== undefined && nav !== null && "voice" in nav ? nav.voice : undefined;
  };
  const textOf = (state: AppState) => textContents(render(state)).join("\n");
  const revising = board([
    incident({
      ...stages.ready,
      fix: { status: "revising", proposal: FIX, instruction: HEARD, via: "voice" },
    }),
  ]);
  /** A 1.5 s take from the cockpit, on the review screen with what the server heard. */
  const review = () =>
    run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
      [heard(T0), T0 + 2100],
    ]);

  it("sends the audio on release and shows the words it gets back, revising nothing", () => {
    const step = review();
    expect(step.effects).toEqual([
      { type: "mic_start" },
      { type: "mic_stop" },
      { type: "send_voice", incidentId: "INC-212", take: T0 },
    ]);
    expect(voiceOf(step.state)).toEqual({ kind: "review", transcript: HEARD });
    expect(textOf(step.state)).toContain(`"${HEARD}"`);
    expect(hintOf(step.state)).toMatch(/^TAP send · HOLD redo · 2×TAP cancel /);
  });

  it("sends the reviewed words on a tap, once, and returns to the cockpit as the fix revises", () => {
    const sent = run(review().state, [
      [{ type: "tap" }, T0 + 4000],
      [{ type: "tap" }, T0 + 4100],
    ]);
    expect(sent.effects).toEqual([
      {
        type: "send",
        message: { type: "TWEAK_TEXT", incidentId: "INC-212", instruction: HEARD, via: "voice" },
      },
    ]);
    expect(screenOf(sent.state)).toBe("voice");
    const after = reduce(sent.state, { type: "socket_message", message: revising }, T0 + 4300);
    expect(screenOf(after.state)).toBe("cockpit");
  });

  it("records again on a hold, and drops the words of the take it replaced", () => {
    const again = run(review().state, [
      [{ type: "hold_start" }, T0 + 4000],
      [{ type: "hold_end" }, T0 + 5500],
      [heard(T0, "The wrong words"), T0 + 5600],
    ]);
    expect(again.effects).toEqual([
      { type: "mic_start" },
      { type: "mic_stop" },
      { type: "send_voice", incidentId: "INC-212", take: T0 + 4000 },
    ]);
    expect(voiceOf(again.state)).toMatchObject({ kind: "transcribing", take: T0 + 4000 });
    const second = reduce(again.state, heard(T0 + 4000, "Return 422 instead"), T0 + 6000);
    expect(voiceOf(second.state)).toEqual({ kind: "review", transcript: "Return 422 instead" });
  });

  it("drops the words on a double tap and says nothing was sent", () => {
    const step = reduce(review().state, { type: "double_tap" }, T0 + 4000);
    expect(step.effects).toEqual([]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^Voice tweak cancelled · nothing sent /);
  });

  it("ignores the transcript of a take cancelled while it was transcribing", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
      [{ type: "double_tap" }, T0 + 1800],
      [heard(T0), T0 + 2100],
    ]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^Voice tweak cancelled · nothing sent /);
  });

  it("ignores the ring released after the 10 s limit stopped the take", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "tick" }, T0 + 10_000],
      [heard(T0), T0 + 10_600],
      [{ type: "hold_end" }, T0 + 11_000],
    ]);
    expect(step.effects.filter((e) => e.type === "send")).toEqual([]);
    expect(voiceOf(step.state)).toEqual({ kind: "review", transcript: HEARD });
  });

  it("keeps the words through a dropped socket and refuses to send them until it is live", () => {
    const step = run(review().state, [
      [{ type: "socket_closed" }, T0 + 3000],
      [{ type: "tap" }, T0 + 4000],
    ]);
    expect(step.effects).toEqual([]);
    expect(voiceOf(step.state)).toEqual({ kind: "review", transcript: HEARD });
    expect(step.state.error).toBe("Not live · nothing sent");
  });

  it("gives up after 8 s without a transcript", () => {
    const step = run(cockpit(), [
      [{ type: "hold_start" }, T0],
      [{ type: "hold_end" }, T0 + 1500],
      [{ type: "tick" }, T0 + 9500],
    ]);
    expect(screenOf(step.state)).toBe("cockpit");
    expect(hintOf(step.state)).toMatch(/^No answer from the server /);
  });
});
