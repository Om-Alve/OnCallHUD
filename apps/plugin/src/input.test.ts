import { evenHubEventFromJson } from "@evenrealities/even_hub_sdk";
import { describe, expect, it } from "vitest";
import { toAppEvent } from "./input";

// Payloads as the simulator (0.9.5) delivered them in the sim:probe run.
const fromSim = (type: string, jsonData: Record<string, unknown>) =>
  toAppEvent(evenHubEventFromJson({ type, jsonData }));

describe("toAppEvent", () => {
  it("reads a click on a text container, which arrives as a sysEvent without eventType", () => {
    expect(fromSim("sysEvent", { eventSource: 1 })).toEqual({ type: "tap" });
  });

  it("reads a click on a list, which arrives as a listEvent without eventType", () => {
    expect(fromSim("listEvent", { containerID: 6, containerName: "menu" })).toEqual({
      type: "tap",
    });
  });

  it("reads scrolls from a text container", () => {
    expect(fromSim("textEvent", { containerID: 6, containerName: "menu", eventType: 1 })).toEqual({
      type: "scroll_up",
    });
    expect(fromSim("textEvent", { containerID: 6, containerName: "menu", eventType: 2 })).toEqual({
      type: "scroll_down",
    });
  });

  it("reads double click, long press and release", () => {
    expect(fromSim("sysEvent", { eventType: 3, eventSource: 1 })).toEqual({ type: "double_tap" });
    expect(fromSim("sysEvent", { eventType: 9 })).toEqual({ type: "hold_start" });
    expect(fromSim("sysEvent", { eventType: 10 })).toEqual({ type: "hold_end" });
  });

  it("reads lifecycle events", () => {
    expect(fromSim("sysEvent", { eventType: 4 })).toEqual({ type: "foreground_enter" });
    expect(fromSim("sysEvent", { eventType: 5 })).toEqual({ type: "foreground_exit" });
    expect(fromSim("sysEvent", { eventType: 6 })).toEqual({ type: "exit" });
    expect(fromSim("sysEvent", { eventType: 7 })).toEqual({ type: "exit" });
  });

  it("ignores IMU reports and audio", () => {
    expect(fromSim("sysEvent", { eventType: 8 })).toBeNull();
    expect(toAppEvent({})).toBeNull();
  });
});
