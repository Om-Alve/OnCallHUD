import { describe, expect, it } from "vitest";
import { decodeSaved, encodeSaved, readSaved, SNAPSHOT_KEY } from "./persist";
import { HYDRATE_AFTER_OPEN_MS, NOT_LIVE, nextTickIn, reduce, render } from "./reduce";
import { type AppEvent, type AppState, type Effect, initialState } from "./state";
import { at, executing, ready, standby, tweaking, undoWindow, update } from "./test-fixtures";

const T0 = at(19, 20);
const SAVED_AT = at(19, 14, 30);
const ACCEPT: Effect = { type: "send", message: { type: "ACCEPT_FIX", incidentId: "INC-204" } };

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
const hintOf = (state: AppState) => texts(state).at(-1);

/** A cold start: the saved cockpit restored before the socket connects. */
const coldStart = (connection: AppState["connection"] = "connecting") => {
  const restored = reduce(
    initialState(T0),
    { type: "restored", message: update(ready, at(19, 14)), savedAt: SAVED_AT },
    T0,
  ).state;
  return { ...restored, connection };
};

describe("saved snapshot codec", () => {
  it("round-trips a snapshot with the time it was saved", () => {
    const raw = encodeSaved(update(ready), SAVED_AT);
    expect(decodeSaved(raw)).toEqual({ message: update(ready), savedAt: SAVED_AT });
  });

  it("returns null for an empty key, bad JSON, another version, an ERROR or a broken incident", () => {
    expect(decodeSaved("")).toBe(null);
    expect(decodeSaved(null)).toBe(null);
    expect(decodeSaved("{not json")).toBe(null);
    expect(decodeSaved(JSON.stringify({ v: 2, savedAt: 1, message: update(ready) }))).toBe(null);
    const error = { type: "ERROR", code: "illegal_command", message: "no" };
    expect(decodeSaved(JSON.stringify({ v: 1, savedAt: 1, message: error }))).toBe(null);
    const broken = { ...update(ready), incident: { ...ready, phase: "nope" } };
    expect(decodeSaved(JSON.stringify({ v: 1, savedAt: 1, message: broken }))).toBe(null);
  });

  it("reads the snapshot key and gives up on a host that never answers", async () => {
    const keys: string[] = [];
    const answering = {
      getLocalStorage: async (key: string) => {
        keys.push(key);
        return encodeSaved(standby, SAVED_AT);
      },
      setLocalStorage: async () => true,
    };
    expect(await readSaved(answering, 50)).toEqual({ message: standby, savedAt: SAVED_AT });
    expect(keys).toEqual(["oncall-hud.snapshot"]);
    expect(SNAPSHOT_KEY).toBe("oncall-hud.snapshot");

    const warnings: string[] = [];
    const silent = {
      getLocalStorage: () => new Promise<string>(() => {}),
      setLocalStorage: async () => true,
    };
    expect(await readSaved(silent, 20, (m) => warnings.push(m))).toBe(null);
    expect(warnings).toEqual(["getLocalStorage gave no answer in 20 ms"]);
  });
});

describe("persisting snapshots", () => {
  it("saves every snapshot from the socket or HTTP exactly as the server sent it", () => {
    const raw = update({ ...ready, service: "checkout-api ✓" });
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

describe("a restored snapshot", () => {
  it("shows the saved cockpit at once, marked with the time it was saved", () => {
    const state = coldStart();
    expect(state.view).toEqual({
      phase: "ready",
      incident: {
        ...ready,
        diagnosis: { ...ready.diagnosis, proposedFixOneLiner: "Guard empty cart → return 400" },
      },
      nav: { open: "cockpit", cursor: "accept" },
    });
    expect(state.restored).toEqual({ savedAt: SAVED_AT });
    expect(render(state).screen).toBe("cockpit");
    expect(hintOf(state)).toBe(
      "Saved 19:14 · waiting for the server                       19:20   WS …",
    );
  });

  it("is ignored once the server has sent anything this session", () => {
    const live = reduce(initialState(T0), { type: "socket_message", message: standby }, T0).state;
    const step = reduce(
      live,
      { type: "restored", message: update(ready), savedAt: SAVED_AT },
      T0 + 1,
    );
    expect(step.state.view).toEqual(live.view);
    expect(step.state.restored).toBe(null);
  });

  it("refuses the accept hold, shows why, and lets navigation through", () => {
    const step = run(coldStart("offline"), [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "tick" }, T0 + 2200],
      [{ type: "hold_end" }, T0 + 2300],
    ]);
    expect(step.effects).toEqual([]);
    expect(step.state.view).toEqual({
      ...coldStart().view,
      nav: { open: "accept", cursor: "accept", hold: { kind: "idle" } },
    });
    expect(hintOf(reduce(coldStart("offline"), { type: "hold_start" }, T0).state)).toBe(
      "× Not live · nothing sent                                           19:20   WS ×",
    );
    expect(NOT_LIVE).toBe("Not live · nothing sent");
  });

  it("refuses REJECT_FIX and voice even with the socket open, until a snapshot arrives", () => {
    const online = coldStart("online");
    const reject = run(online, [
      [{ type: "scroll_down" }, T0],
      [{ type: "scroll_down" }, T0],
      [{ type: "tap" }, T0],
      [{ type: "tap" }, T0 + 100],
    ]);
    expect(reject.effects).toEqual([]);
    expect(reject.state.view).toMatchObject({ nav: { open: "reject", sent: false } });
    expect(reduce(online, { type: "hold_start" }, T0)).toEqual({
      state: { ...online, error: NOT_LIVE },
      effects: [],
    });
  });

  it("still lets a tap ask for a SYNC on a saved resolved incident", () => {
    const state = {
      ...reduce(initialState(T0), { type: "restored", message: standby, savedAt: SAVED_AT }, T0)
        .state,
      connection: "online" as const,
    };
    expect(reduce(state, { type: "tap" }, T0).effects).toEqual([
      { type: "send", message: { type: "SYNC" } },
    ]);
  });

  it("goes live on the server's snapshot: the confirm stays open and a hold then sends", () => {
    const step = run(coldStart("offline"), [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "hold_end" }, T0 + 2300],
      [{ type: "socket_opened" }, T0 + 5000],
      [{ type: "socket_message", message: update(ready) }, T0 + 5010],
      [{ type: "hold_start" }, T0 + 6000],
      [{ type: "tick" }, T0 + 8000],
    ]);
    expect(step.effects).toEqual([{ type: "persist", message: update(ready) }, ACCEPT]);
    expect(step.state.restored).toBe(null);
    expect(step.state.error).toBe(null);
  });

  it("shows a saved undo window with no countdown and schedules no frames for it", () => {
    const state: AppState = {
      ...reduce(
        initialState(T0),
        { type: "restored", message: update(undoWindow), savedAt: SAVED_AT },
        undoWindow.undoDeadline - 2000,
      ).state,
      connection: "offline",
    };
    expect(texts(state).slice(3, 5)).toEqual([
      "Accepted PR #412 · outcome not known yet",
      "▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁",
    ]);
    expect(nextTickIn(state)).toBe(60_000 - (state.now % 60_000));
    expect(reduce(state, { type: "tap" }, state.now).effects).toEqual([]);
  });

  it("shows a saved merge as merging, with the saved mark", () => {
    const state = reduce(
      initialState(T0),
      { type: "restored", message: update(executing), savedAt: SAVED_AT },
      T0,
    ).state;
    expect(texts(state)[3]).toBe("▶ Merging PR #412…");
    expect(hintOf(state)).toBe(
      "Saved 19:14 · waiting for the server                       19:20   WS …",
    );
  });

  it("marks a saved standby as last known", () => {
    const state = reduce(
      initialState(T0),
      { type: "restored", message: standby, savedAt: SAVED_AT },
      T0,
    ).state;
    expect(texts(state)[3]?.split("\n")[0]).toBe("○ ALL SYSTEMS NOMINAL · last known");
  });
});

describe("a hold when the socket drops", () => {
  it("is cancelled, says nothing was sent, and the threshold tick sends nothing", () => {
    const live = reduce(
      initialState(T0),
      { type: "socket_message", message: update(ready) },
      T0,
    ).state;
    const step = run(live, [
      [{ type: "tap" }, T0],
      [{ type: "hold_start" }, T0 + 100],
      [{ type: "socket_closed" }, T0 + 900],
      [{ type: "tick" }, T0 + 2100],
    ]);
    expect(step.effects).toEqual([]);
    expect(step.state.view).toMatchObject({ nav: { open: "accept", hold: { kind: "idle" } } });
    expect(step.state.error).toBe(NOT_LIVE);
  });
});

describe("hydration after the socket opens", () => {
  it("asks over HTTP once when no snapshot arrives within a second", () => {
    const opened = reduce(initialState(T0), { type: "socket_opened" }, T0).state;
    expect(HYDRATE_AFTER_OPEN_MS).toBe(1000);
    expect(nextTickIn({ ...opened, now: T0 + 400 })).toBe(600);
    expect(reduce(opened, { type: "tick" }, T0 + 999).effects).toEqual([]);
    const step = run(opened, [
      [{ type: "tick" }, T0 + 1000],
      [{ type: "tick" }, T0 + 2000],
    ]);
    expect(step.effects).toEqual([{ type: "hydrate" }]);
  });

  it("does not ask when the socket's snapshot came first, or the socket closed again", () => {
    const answered = run(initialState(T0), [
      [{ type: "socket_opened" }, T0],
      [{ type: "socket_message", message: update(tweaking) }, T0 + 30],
      [{ type: "tick" }, T0 + 1500],
    ]);
    expect(answered.effects).toEqual([{ type: "persist", message: update(tweaking) }]);
    const closed = run(initialState(T0), [
      [{ type: "socket_opened" }, T0],
      [{ type: "socket_closed" }, T0 + 200],
      [{ type: "tick" }, T0 + 1500],
    ]);
    expect(closed.effects).toEqual([]);
  });
});
