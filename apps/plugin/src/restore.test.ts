import { describe, expect, it } from "vitest";
import { decodeSaved, encodeSaved, readSaved, SNAPSHOT_KEY } from "./persist";
import { reduce, render } from "./reduce";
import { type AppEvent, type AppState, type Effect, initialState, NOT_LIVE } from "./state";
import { at, board, incident, NOW, OTHERS, STANDBY, stages } from "./test-fixtures";

const T0 = NOW;
const SAVED_AT = at(19, 14, 30);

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

const texts = (state: AppState) =>
  render(state).containers.flatMap((c) => (c.kind === "text" ? [c.content] : []));
const hintOf = (state: AppState) => texts(state).at(-1) ?? "";
const screenOf = (state: AppState) => render(state).screen;

const ONE = board([incident(stages.ready)], { serverTime: at(19, 14) });
const TWO = board([incident(stages.ready), OTHERS.billing], { serverTime: at(19, 14) });

/** A cold start: the saved board restored before the socket connects. */
const coldStart = (connection: AppState["connection"] = "connecting", saved = ONE) => {
  const restored = reduce(
    initialState(T0),
    { type: "restored", message: saved, savedAt: SAVED_AT },
    T0,
  ).state;
  return { ...restored, connection };
};

describe("the saved board codec", () => {
  it("returns null for an empty key, bad JSON, version 1, an ERROR or a broken board", () => {
    expect(decodeSaved("")).toBe(null);
    expect(decodeSaved(null)).toBe(null);
    expect(decodeSaved("{not json")).toBe(null);
    const oldSnapshot = { type: "STANDBY", serverTime: 1, services: [], recent: [] };
    expect(decodeSaved(JSON.stringify({ v: 1, savedAt: 1, message: oldSnapshot }))).toBe(null);
    expect(decodeSaved(JSON.stringify({ v: 1, savedAt: 1, message: TWO }))).toBe(null);
    const error = { type: "ERROR", code: "illegal_command", message: "no" };
    expect(decodeSaved(JSON.stringify({ v: 2, savedAt: 1, message: error }))).toBe(null);
    const broken = { ...TWO, incidents: [{ ...incident(stages.ready), stage: { phase: "nope" } }] };
    expect(decodeSaved(JSON.stringify({ v: 2, savedAt: 1, message: broken }))).toBe(null);
  });

  /** An in-memory stand-in for one store, keyed like the real ones. */
  const memory = (initial: Record<string, string> = {}) => {
    const items = new Map(Object.entries(initial));
    return {
      items,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      getLocalStorage: async (key: string) => items.get(key) ?? "",
      setLocalStorage: async (key: string, value: string) => {
        items.set(key, value);
        return true;
      },
    };
  };

  it("gives up on a bridge that never answers and still reads the WebView copy", async () => {
    const warnings: string[] = [];
    const silent = {
      getLocalStorage: () => new Promise<string>(() => {}),
      setLocalStorage: async () => true,
    };
    const web = memory({ [SNAPSHOT_KEY]: encodeSaved(STANDBY, SAVED_AT) });
    expect(await readSaved(silent, web, 20, (m) => warnings.push(m))).toEqual({
      message: STANDBY,
      savedAt: SAVED_AT,
      source: "webview",
    });
    expect(warnings).toEqual(["getLocalStorage gave no answer in 20 ms"]);
  });
});

describe("a restored board", () => {
  it("refuses the accept hold, shows why, and lets navigation through", () => {
    const step = run(coldStart("offline"), [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "tick" }, T0 + 2200],
      [{ type: "hold_end" }, T0 + 2300],
    ]);
    expect(step.effects).toEqual([]);
    expect(screenOf(step.state)).toBe("accept_confirm");
    expect(step.state.error).toBe(NOT_LIVE);
    expect(hintOf(step.state)).toMatch(/^× Not live · nothing sent {2,}19:20 {3}WS ×$/);
  });

  it("refuses REJECT and voice even with the socket open, until a board arrives", () => {
    const online = coldStart("online");
    const reject = run(online, [
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0 + 100],
    ]);
    expect(reject.effects).toEqual([]);
    expect(screenOf(reject.state)).toBe("reject_confirm");
    expect(reduce(online, { type: "hold_start" }, T0)).toEqual({
      state: { ...online, error: NOT_LIVE },
      effects: [],
    });
  });
});

describe("a hold when the socket drops", () => {
  it("is cancelled, says nothing was sent, and the threshold tick sends nothing", () => {
    const live = reduce(initialState(T0), { type: "socket_message", message: ONE }, T0).state;
    const step = run(live, [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "socket_closed" }, T0 + 900],
      [{ type: "tick" }, T0 + 2100],
    ]);
    expect(step.effects).toEqual([]);
    expect(step.state.lens.focus).toMatchObject({
      nav: { open: "accept", hold: { kind: "idle" } },
    });
    expect(step.state.error).toBe(NOT_LIVE);
  });
});
