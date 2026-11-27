import { describe, expect, it } from "vitest";
import { decodeSaved, encodeSaved, readSaved, SNAPSHOT_KEY, writeSaved } from "./persist";
import { HYDRATE_AFTER_OPEN_MS, nextTickIn, reduce, render } from "./reduce";
import { type AppEvent, type AppState, type Effect, initialState, NOT_LIVE } from "./state";
import { at, board, incident, NOW, OTHERS, SHA, STANDBY, stages } from "./test-fixtures";

const T0 = NOW;
const SAVED_AT = at(19, 14, 30);
const ACCEPT: Effect = {
  type: "send",
  message: { type: "ACCEPT", incidentId: "INC-212", proposal: "fix", headSha: SHA.fix },
};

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
  it("round-trips a board with the time it was saved", () => {
    expect(decodeSaved(encodeSaved(TWO, SAVED_AT))).toEqual({ message: TWO, savedAt: SAVED_AT });
  });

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

  it("writes both stores under one key and restores the newer copy", async () => {
    const bridge = memory();
    const web = memory();
    writeSaved(bridge, web, TWO, SAVED_AT);
    await Promise.resolve();
    expect(bridge.items.get(SNAPSHOT_KEY)).toBe(encodeSaved(TWO, SAVED_AT));
    expect(web.items.get(SNAPSHOT_KEY)).toBe(encodeSaved(TWO, SAVED_AT));
    const older = encodeSaved(STANDBY, SAVED_AT);
    const newer = encodeSaved(TWO, SAVED_AT + 1000);
    expect(
      await readSaved(memory({ [SNAPSHOT_KEY]: newer }), memory({ [SNAPSHOT_KEY]: older }), 50),
    ).toEqual({ message: TWO, savedAt: SAVED_AT + 1000, source: "bridge" });
    // The simulator's case: the bridge forgot everything when its process restarted.
    expect(await readSaved(memory(), memory({ [SNAPSHOT_KEY]: older }), 50)).toEqual({
      message: STANDBY,
      savedAt: SAVED_AT,
      source: "webview",
    });
  });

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

describe("persisting boards", () => {
  it("saves every board from the socket or HTTP exactly as the server sent it", () => {
    const raw = board([incident(stages.ready, { service: "checkout-api ✓" })]);
    for (const type of ["socket_message", "hydrated"] as const) {
      expect(reduce(initialState(T0), { type, message: raw }, T0).effects).toEqual([
        { type: "persist", message: raw },
      ]);
    }
  });

  it("does not save an ERROR", () => {
    const error = { type: "ERROR" as const, code: "illegal_command", message: "no" };
    expect(
      reduce(initialState(T0), { type: "socket_message", message: error }, T0).effects,
    ).toEqual([]);
  });
});

describe("a restored board", () => {
  it("shows the saved card of a lone incident at once, marked with the time it was saved", () => {
    const state = coldStart();
    expect(screenOf(state)).toBe("cockpit");
    expect(state.restored).toEqual({ savedAt: SAVED_AT });
    expect(hintOf(state)).toMatch(/^Saved 19:14 · waiting for the server {2,}19:20 {3}WS …$/);
  });

  it("shows the saved inbox for several, and lets the wearer move and open cards", () => {
    const step = run(coldStart("offline", TWO), [
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
    ]);
    expect(screenOf(coldStart("offline", TWO))).toBe("inbox");
    expect(texts(step.state)[0]).toMatch(/^\[P1\] billing-worker · INC-213/);
    expect(step.effects).toEqual([]);
  });

  it("is ignored once the server has sent anything this session", () => {
    const live = reduce(initialState(T0), { type: "socket_message", message: STANDBY }, T0).state;
    const step = reduce(live, { type: "restored", message: TWO, savedAt: SAVED_AT }, T0 + 1);
    expect(step.state).toEqual({ ...live, now: T0 + 1 });
  });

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

  it("still lets a tap on standby ask for a SYNC", () => {
    const state = { ...coldStart("online", STANDBY) };
    expect(reduce(state, { type: "tap" }, T0).effects).toEqual([
      { type: "send", message: { type: "SYNC" } },
    ]);
  });

  it("goes live on the server's board: the confirm stays open and a hold then sends", () => {
    const live = board([incident(stages.ready)]);
    const step = run(coldStart("offline"), [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "hold_end" }, T0 + 2300],
      [{ type: "socket_opened" }, T0 + 5000],
      [{ type: "socket_message", message: live }, T0 + 5010],
      [{ type: "hold_start" }, T0 + 6000],
      [{ type: "tick" }, T0 + 8000],
    ]);
    expect(step.effects).toEqual([{ type: "persist", message: live }, ACCEPT]);
    expect(step.state.restored).toBe(null);
  });

  it("shows a saved undo window with no countdown and schedules no frames for it", () => {
    const undo = board([incident(stages.undo_window)]);
    const state = coldStart("offline", undo);
    expect(texts(state)[3]).toBe("Accepted PR #41 · outcome not known yet");
    expect(nextTickIn(state)).toBe(60_000 - (T0 % 60_000));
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

describe("hydration after the socket opens", () => {
  it("asks over HTTP once when no board arrives within a second", () => {
    const opened = reduce(initialState(T0), { type: "socket_opened" }, T0).state;
    expect(HYDRATE_AFTER_OPEN_MS).toBe(1000);
    expect(nextTickIn({ ...opened, now: T0 + 400 })).toBe(600);
    const step = run(opened, [
      [{ type: "tick" }, T0 + 999],
      [{ type: "tick" }, T0 + 1000],
      [{ type: "tick" }, T0 + 2000],
    ]);
    expect(step.effects).toEqual([{ type: "hydrate" }]);
  });

  it("does not ask when the socket's board came first", () => {
    const answered = run(initialState(T0), [
      [{ type: "socket_opened" }, T0],
      [{ type: "socket_message", message: STANDBY }, T0 + 30],
      [{ type: "tick" }, T0 + 1500],
    ]);
    expect(answered.effects).toEqual([{ type: "persist", message: STANDBY }]);
  });
});
