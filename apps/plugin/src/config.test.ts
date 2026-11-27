import { describe, expect, it } from "vitest";
import { deviceAuth, parseConfig } from "./config";

describe("parseConfig", () => {
  it("derives the socket and the owner's page from the server's origin", () => {
    expect(parseConfig("https://hud.example.com/ignored")).toEqual({
      httpBase: "https://hud.example.com",
      socketUrl: "wss://hud.example.com/ws/hud",
      ownerPageUrl: "https://hud.example.com/owner",
    });
    expect(parseConfig(undefined).socketUrl).toBe("ws://localhost:8787/ws/hud");
  });

  it("refuses a server that is not http or https", () => {
    expect(() => parseConfig("ftp://hud.example.com")).toThrow(
      "VITE_SERVER_URL must be http or https, got ftp://hud.example.com",
    );
  });
});

describe("deviceAuth", () => {
  it("puts the device token in a subprotocol for the socket and a bearer header for /api", () => {
    expect(deviceAuth("0123456789abcdef0123456789abcdef")).toEqual({
      socketProtocols: ["oncall-hud", "oncall-hud-token.0123456789abcdef0123456789abcdef"],
      apiHeaders: { Authorization: "Bearer 0123456789abcdef0123456789abcdef" },
    });
  });
});
