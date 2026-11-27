import { describe, expect, it } from "vitest";
import { Backoff, HudSocket, type SocketHandlers } from "./socket";
import type { SocketEvent } from "./state";

function harness(onClose?: (code: number | undefined, client: HudSocket) => void) {
  const sockets: {
    url: string;
    protocols: string[];
    handlers: SocketHandlers;
    sent: string[];
    open: boolean;
  }[] = [];
  const delays: number[] = [];
  let pending: (() => void) | null = null;
  const events: SocketEvent[] = [];
  const warnings: string[] = [];
  const client: HudSocket = new HudSocket({
    url: "ws://hub/ws/hud",
    ...(onClose === undefined ? {} : { onClose: (code) => onClose(code, client) }),
    protocols: ["oncall-hud", "oncall-hud-token.0123456789abcdef0123456789abcdef"],
    onEvent: (e) => events.push(e),
    onWarning: (w) => warnings.push(w),
    backoff: new Backoff(() => 0.5),
    createSocket: (url, handlers, protocols) => {
      const socket = { url, protocols, handlers, sent: [] as string[], open: false };
      sockets.push(socket);
      return {
        isOpen: () => socket.open,
        send: (data) => socket.sent.push(data),
        close: () => handlers.close(),
      };
    },
    schedule: (fn, ms) => {
      delays.push(ms);
      pending = fn;
      return ms;
    },
    cancel: () => {
      pending = null;
    },
  });
  const latest = () => sockets[sockets.length - 1] as (typeof sockets)[number];
  return {
    client,
    sockets,
    delays,
    events,
    warnings,
    latest,
    open() {
      latest().open = true;
      latest().handlers.open();
    },
    drop(code?: number) {
      latest().open = false;
      latest().handlers.close(code);
    },
    fire() {
      const fn = pending;
      pending = null;
      fn?.();
    },
  };
}

const EMPTY_BOARD = {
  type: "BOARD",
  serverTime: 1,
  services: ["api"],
  agents: { running: 0, max: 2 },
  incidents: [],
  recent: [],
};

describe("HudSocket", () => {
  it("offers the HUD token as a subprotocol on every connect", () => {
    const h = harness();
    h.client.start();
    h.drop();
    h.fire();
    expect(h.sockets.map((socket) => [socket.url, socket.protocols])).toEqual([
      ["ws://hub/ws/hud", ["oncall-hud", "oncall-hud-token.0123456789abcdef0123456789abcdef"]],
      ["ws://hub/ws/hud", ["oncall-hud", "oncall-hud-token.0123456789abcdef0123456789abcdef"]],
    ]);
  });

  it("backs off 1 s, 2 s, 4 s, 8 s, 15 s, 15 s and resets after a successful open", () => {
    const h = harness();
    h.client.start();
    for (let i = 0; i < 6; i++) {
      h.drop();
      h.fire();
    }
    expect(h.delays).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
    h.open();
    h.drop();
    expect(h.delays.at(-1)).toBe(1000);
    expect(h.sockets).toHaveLength(7);
  });

  it("keeps jittered delays within 20 percent and under the cap", () => {
    const low = new Backoff(() => 0);
    const high = new Backoff(() => 1);
    expect([low.next(), low.next(), low.next(), low.next(), low.next()]).toEqual([
      800, 1600, 3200, 6400, 12000,
    ]);
    expect([high.next(), high.next(), high.next(), high.next(), high.next()]).toEqual([
      1200, 2400, 4800, 9600, 15000,
    ]);
  });

  it("parses frames into socket events and drops malformed ones", () => {
    const h = harness();
    h.client.start();
    h.open();
    h.latest().handlers.message(JSON.stringify(EMPTY_BOARD));
    h.latest().handlers.message("not json");
    h.latest().handlers.message(JSON.stringify({ type: "NOPE" }));
    expect(h.events).toEqual([
      { type: "socket_opened" },
      {
        type: "socket_message",
        message: EMPTY_BOARD,
      },
    ]);
    expect(h.warnings).toHaveLength(2);
  });

  it("sends only while open", () => {
    const h = harness();
    h.client.start();
    expect(h.client.send({ type: "SYNC" })).toBe(false);
    h.open();
    expect(h.client.send({ type: "SYNC" })).toBe(true);
    expect(h.latest().sent).toEqual(['{"type":"SYNC"}']);
  });

  it("stops reconnecting after close and reports no close event for it", () => {
    const h = harness();
    h.client.start();
    h.open();
    h.client.close();
    h.fire();
    expect(h.sockets).toHaveLength(1);
    expect(h.events).toEqual([{ type: "socket_opened" }]);
  });

  it("tells the shell each close code, and a close from there stops reconnecting", () => {
    const codes: (number | undefined)[] = [];
    const h = harness((code, client) => {
      codes.push(code);
      if (code === 4401) client.close();
    });
    h.client.start();
    h.open();
    h.drop(1006);
    h.fire();
    h.open();
    h.drop(4401);
    h.fire();
    expect(codes).toEqual([1006, 4401]);
    expect(h.sockets).toHaveLength(2);
  });
});
