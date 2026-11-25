import { TEXT_CONTAINER_MAX_BYTES } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { textContents } from "./page";
import { render } from "./reduce";
import { type AppState, initialState } from "./state";

const at = (h: number, m: number) => new Date(2026, 10, 25, h, m).getTime();

const online: AppState = {
  connection: "online",
  now: at(19, 14),
  ui: { screen: "standby" },
  snapshot: {
    type: "STANDBY",
    serverTime: at(19, 14),
    services: ["checkout-api", "auth-api", "worker"],
    recent: [
      { incidentId: "INC-203", service: "checkout-api", outcome: "resolved", closedAt: at(18, 2) },
      { incidentId: "INC-202", service: "auth-api", outcome: "escalated", closedAt: at(16, 40) },
    ],
  },
};

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

describe("render standby", () => {
  it("shows the services, recent incidents, clock and online mark", () => {
    const page = render(online);
    expect(page.screen).toBe("standby");
    expect(textContents(page)).toEqual([
      "ONCALL HUD · SHIFT ACTIVE",
      "19:14   WS √",
      "",
      [
        "● ALL SYSTEMS NOMINAL",
        "Services: checkout-api, auth-api, worker (0 active)",
        "",
        "18:02 · INC-203 · checkout-api · resolved",
        "16:40 · INC-202 · auth-api · escalated",
      ].join("\n"),
      "[TAP] Sync status          [2×TAP] Exit on-call shift",
    ]);
  });

  it("marks the last snapshot as last known while offline", () => {
    const texts = textContents(render({ ...online, connection: "offline" }));
    expect(texts[1]).toBe("19:14   WS ×");
    expect(texts[3]?.split("\n")[0]).toBe("○ ALL SYSTEMS NOMINAL · last known");
  });

  it("shows a connecting state and no service list before any snapshot", () => {
    const texts = textContents(render(initialState(at(19, 14))));
    expect(texts[1]).toBe("19:14   WS …");
    expect(texts[3]).toBe("○ CONNECTING\nWaiting for the OnCall server…");
    expect(texts.join("\n")).not.toContain("Services");
  });

  it("waits for the first status once connected, still without a service list", () => {
    const texts = textContents(render({ ...initialState(at(19, 14)), connection: "online" }));
    expect(texts[1]).toBe("19:14   WS √");
    expect(texts[3]).toBe("○ CONNECTED\nWaiting for the first status…");
  });

  it("says the server is unreachable when offline before any snapshot", () => {
    const texts = textContents(render({ ...initialState(at(19, 14)), connection: "offline" }));
    expect(texts[3]).toBe("× SERVER UNREACHABLE\nRetrying in the background…");
  });

  it("keeps every text within the container byte limit, even with a long service list", () => {
    const services = Array.from({ length: 200 }, (_, i) => `service-number-${i}`);
    const page = render({
      ...online,
      snapshot: { type: "STANDBY", serverTime: 0, services, recent: [] },
    });
    const texts = textContents(page);
    for (const text of texts) expect(utf8Bytes(text)).toBeLessThanOrEqual(TEXT_CONTAINER_MAX_BYTES);
    expect(texts[3]).toBe(
      "● ALL SYSTEMS NOMINAL\nServices: service-number-0, service-numbe… (0 active)",
    );
  });

  it("has exactly one container that captures events", () => {
    for (const state of [online, initialState(0)]) {
      expect(render(state).containers.filter((c) => c.captures)).toHaveLength(1);
    }
  });

  it("keeps every container on the 576x288 lens with a right margin", () => {
    for (const c of render(online).containers) {
      expect(c.x).toBeGreaterThanOrEqual(16);
      expect(c.x + c.width).toBeLessThanOrEqual(552);
      expect(c.y + c.height).toBeLessThanOrEqual(288);
    }
  });
});
