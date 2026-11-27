import { describe, expect, it } from "vitest";
import { isTailscale, parseConfig, parseServerAddress, serverFromLink } from "./config";

describe("parseConfig", () => {
  it("derives the socket and the owner's page from the server's origin", () => {
    expect(parseConfig("https://hud.example.com/ignored")).toEqual({
      httpBase: "https://hud.example.com",
      socketUrl: "wss://hud.example.com/ws/hud",
      ownerPageUrl: "https://hud.example.com/owner",
    });
    expect(parseConfig("http://localhost:8787").socketUrl).toBe("ws://localhost:8787/ws/hud");
  });
});

describe("parseServerAddress", () => {
  it.each([
    ["my-mac.tail1234.ts.net", "https://my-mac.tail1234.ts.net"],
    ["  my-mac.tail1234.ts.net:8443  ", "https://my-mac.tail1234.ts.net:8443"],
    ["https://my-mac.tail1234.ts.net/owner", "https://my-mac.tail1234.ts.net"],
    ["http://192.168.1.20:8787", "http://192.168.1.20:8787"],
  ])("reads %j as %s", (typed, origin) => {
    expect(parseServerAddress(typed)).toEqual({ ok: true, origin });
  });

  it.each([
    ["", "Enter your server's address."],
    ["   ", "Enter your server's address."],
    ["not an address", "That is not a valid address."],
    ["ftp://my-mac.tail1234.ts.net", "Use an https address."],
  ])("refuses %j: %s", (typed, error) => {
    expect(parseServerAddress(typed)).toEqual({ ok: false, error });
  });
});

describe("isTailscale", () => {
  it("is true only for an https name under ts.net, on the default port or 8787", () => {
    expect(isTailscale("https://my-mac.tail1234.ts.net")).toBe(true);
    expect(isTailscale("https://my-mac.tail1234.ts.net:8787")).toBe(true);
    expect(isTailscale("https://my-mac.tail1234.ts.net:8443")).toBe(false);
    expect(isTailscale("http://my-mac.tail1234.ts.net")).toBe(false);
    expect(isTailscale("https://ts.net.example.com")).toBe(false);
    expect(isTailscale("http://192.168.1.20:8787")).toBe(false);
  });
});

describe("serverFromLink", () => {
  it("reads the address, an empty one, or none", () => {
    expect(serverFromLink("#server=http%3A%2F%2F127.0.0.1%3A8791")).toBe("http://127.0.0.1:8791");
    expect(serverFromLink("#server=")).toBe("");
    expect(serverFromLink("")).toBeNull();
  });
});
