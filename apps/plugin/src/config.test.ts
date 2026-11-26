import { describe, expect, it } from "vitest";
import { parseConfig } from "./config";

describe("parseConfig", () => {
  it("puts the HUD token in a subprotocol for the socket and a bearer header for /api", () => {
    expect(
      parseConfig("https://hud.example.com/ignored", "0123456789abcdef0123456789abcdef"),
    ).toEqual({
      httpBase: "https://hud.example.com",
      socketUrl: "wss://hud.example.com/ws/hud",
      socketProtocols: ["oncall-hud", "oncall-hud-token.0123456789abcdef0123456789abcdef"],
      apiHeaders: { Authorization: "Bearer 0123456789abcdef0123456789abcdef" },
    });
  });

  it("keeps the token out of the socket URL", () => {
    expect(parseConfig(undefined, "0123456789abcdef0123456789abcdef").socketUrl).toBe(
      "ws://localhost:8787/ws/hud",
    );
  });
});
