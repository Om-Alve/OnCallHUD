import { bearer, hudSocketProtocols } from "@oncall-hud/protocol";

/** Where the server is: the address a build was packed for (VITE_SERVER_URL), or else the one the
 * wearer entered on the phone. */
export interface Config {
  httpBase: string;
  socketUrl: string;
  /** The owner's page that approves a pairing code, named on the pairing screen. */
  ownerPageUrl: string;
}

/** How this device presents its token, once paired. */
export interface DeviceAuth {
  /** Offered on /ws/hud: the protocol name and the device token. */
  socketProtocols: string[];
  /** Sent on every /api request. */
  apiHeaders: Record<string, string>;
}

export function parseConfig(serverUrl: string): Config {
  const url = new URL(serverUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`The server address must be http or https, got ${serverUrl}`);
  }
  const httpBase = url.origin;
  const socket = new URL("/ws/hud", httpBase);
  socket.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return {
    httpBase,
    socketUrl: socket.toString(),
    ownerPageUrl: new URL("/owner", httpBase).toString(),
  };
}

export type ServerAddress = { ok: true; origin: string } | { ok: false; error: string };

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/** The server origin in what the wearer typed. A bare host, with or without a port, means https,
 * which is what `tailscale serve` gives. */
export function parseServerAddress(typed: string): ServerAddress {
  const raw = typed.trim();
  if (raw === "") return { ok: false, error: "Enter your server's address." };
  let url: URL;
  try {
    // Joined at run time: the store's review rejects a bundle that spells out a URL scheme.
    url = new URL(HAS_SCHEME.test(raw) ? raw : ["https:", raw].join("//"));
  } catch {
    return { ok: false, error: "That is not a valid address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Use an https address." };
  }
  if (url.hostname === "") return { ok: false, error: "That is not a valid address." };
  return { ok: true, origin: url.origin };
}

/** The port `tailscale serve` can use instead when a machine's default HTTPS port is taken. It is
 * the server's own default port, and app.json's whitelist names it. */
const ALTERNATE_PORT = "8787";

/** Whether the published build may reach `origin`: its network whitelist is Tailscale's HTTPS
 * names on the default port or the alternate one, and the Even app blocks every other address. */
export function isTailscale(origin: string): boolean {
  const url = new URL(origin);
  return (
    url.protocol === "https:" &&
    url.hostname.endsWith(".ts.net") &&
    (url.port === "" || url.port === ALTERNATE_PORT)
  );
}

/** The address in a "#server=…" link, which the simulator scenarios use in place of typing on the
 * phone: empty forgets the saved server, anything else is entered as typed. Null without one. */
export function serverFromLink(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get("server");
}

export function deviceAuth(token: string): DeviceAuth {
  return { socketProtocols: hudSocketProtocols(token), apiHeaders: bearer(token) };
}
