import { describe, expect, it } from "vitest";
import { parseConfig } from "./config";

describe("parseConfig", () => {
  it("derives the socket and the owner's page from the server's origin", () => {
    expect(parseConfig("https://hud.example.com/ignored")).toEqual({
      httpBase: "https://hud.example.com",
      socketUrl: "wss://hud.example.com/ws/hud",
      ownerPageUrl: "https://hud.example.com/owner",
    });
    expect(parseConfig(undefined).socketUrl).toBe("ws://localhost:8787/ws/hud");
  });
});
