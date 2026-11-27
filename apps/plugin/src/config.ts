import { bearer, hudSocketProtocols } from "@oncall-hud/protocol";

/** Where the server is: the one value fixed at build time (VITE_SERVER_URL). */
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

export const DEFAULT_SERVER_URL = "http://localhost:8787";

export function parseConfig(serverUrl: string | undefined): Config {
  const raw = serverUrl === undefined || serverUrl === "" ? DEFAULT_SERVER_URL : serverUrl;
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`VITE_SERVER_URL must be http or https, got ${raw}`);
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

export function deviceAuth(token: string): DeviceAuth {
  return { socketProtocols: hudSocketProtocols(token), apiHeaders: bearer(token) };
}
