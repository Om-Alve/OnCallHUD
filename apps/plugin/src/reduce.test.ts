import type { ServerMessage } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { textContents } from "./page";
import { reduce, render } from "./reduce";
import { type AppState, initialState } from "./state";

const at = (h: number, m: number) => new Date(2026, 10, 25, h, m).getTime();

const standby: ServerMessage = {
  type: "STANDBY",
  serverTime: at(19, 14),
  services: ["checkout-api", "auth-api", "worker"],
  recent: [],
};

const online: AppState = {
  ...initialState(at(19, 14)),
  connection: "online",
  snapshot: standby,
};

describe("reduce", () => {
  it("sends SYNC on tap in standby", () => {
    const step = reduce(online, { type: "tap" });
    expect(step.effects).toEqual([{ type: "send", message: { type: "SYNC" } }]);
    expect(step.state).toEqual(online);
  });

  it("exits on double tap in standby", () => {
    expect(reduce(online, { type: "double_tap" }).effects).toEqual([{ type: "exit" }]);
  });

  it("goes online and stores the snapshot when STANDBY arrives while connecting", () => {
    const step = reduce(initialState(at(19, 14)), { type: "socket_message", message: standby });
    expect(step.state.connection).toBe("online");
    expect(step.state.snapshot).toEqual(standby);
    expect(step.effects).toEqual([]);
  });

  it("goes offline on close and keeps the last snapshot", () => {
    const step = reduce(online, { type: "socket_closed" });
    expect(step.state.connection).toBe("offline");
    expect(step.state.snapshot).toEqual(standby);
  });

  it("changes only the clock text on tick", () => {
    const step = reduce(online, { type: "tick", now: at(19, 15) });
    expect(step.effects).toEqual([]);
    const before = textContents(render(online));
    const after = textContents(render(step.state));
    expect(before[1]).toBe("19:14   WS √");
    expect(after[1]).toBe("19:15   WS √");
    expect(after.filter((_, i) => i !== 1)).toEqual(before.filter((_, i) => i !== 1));
  });

  it("hydrates on foreground enter", () => {
    expect(reduce(online, { type: "foreground_enter" }).effects).toEqual([{ type: "hydrate" }]);
  });

  it("does nothing on foreground exit", () => {
    expect(reduce(online, { type: "foreground_exit" })).toEqual({ state: online, effects: [] });
  });

  it("disconnects on exit", () => {
    expect(reduce(online, { type: "exit" }).effects).toEqual([{ type: "disconnect" }]);
  });

  it("stores a hydrated snapshot without claiming the socket is up", () => {
    const offline: AppState = { ...initialState(at(19, 14)), connection: "offline" };
    const step = reduce(offline, { type: "hydrated", message: standby });
    expect(step.state.connection).toBe("offline");
    expect(step.state.snapshot).toEqual(standby);
  });

  it("ignores an ERROR message", () => {
    const step = reduce(online, {
      type: "socket_message",
      message: { type: "ERROR", code: "bad_frame", message: "nope" },
    });
    expect(step.state.snapshot).toEqual(standby);
  });
});
