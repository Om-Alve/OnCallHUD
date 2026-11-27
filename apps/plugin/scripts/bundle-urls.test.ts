import { describe, expect, it } from "vitest";
import { covers, outsideWhitelist } from "./bundle-urls";

const TAILSCALE = ["https://*.ts.net", "wss://*.ts.net"];

describe("covers", () => {
  it("matches a wildcard entry against any subdomain, with the same scheme and port", () => {
    expect(covers("https://*.ts.net", "https://mac.tail1234.ts.net/owner")).toBe(true);
    expect(covers("wss://*.ts.net", "wss://mac.tail1234.ts.net/ws/hud")).toBe(true);
    expect(covers("https://*.ts.net", "http://mac.tail1234.ts.net")).toBe(false);
    expect(covers("https://*.ts.net", "https://mac.tail1234.ts.net:8443")).toBe(false);
    expect(covers("https://*.ts.net", "https://ts.net.example.com")).toBe(false);
    expect(covers("https://*.ts.net", "https://evilts.net")).toBe(false);
  });

  it("matches any other entry against its own origin only", () => {
    expect(covers("http://localhost:8787", "http://localhost:8787/pair/start")).toBe(true);
    expect(covers("http://localhost:8787", "http://localhost:8788")).toBe(false);
    expect(covers("http://localhost:8787", "ws://localhost:8787/ws/hud")).toBe(false);
  });
});

describe("outsideWhitelist", () => {
  it("finds each URL the whitelist does not cover, once, down to a bare scheme", () => {
    const bundle = [
      'fetch("http://localhost:8787/api")',
      '"http://localhost:8787/api"',
      '"https://"+host',
      '"https://mac.tail1234.ts.net/owner"',
      'placeholder:"my-server.my-tailnet.ts.net"',
    ].join(";");
    expect(outsideWhitelist(bundle, TAILSCALE)).toEqual(["http://localhost:8787/api", "https://"]);
  });
});
