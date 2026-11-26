import { bearer, hudSocketProtocols } from "@oncall-hud/protocol";

export interface Config {
  httpBase: string;
  socketUrl: string;
  /** Offered on /ws/hud: the protocol name and the HUD token. */
  socketProtocols: string[];
  /** Sent on every /api request. */
  apiHeaders: Record<string, string>;
}

export const DEFAULT_SERVER_URL = "http://localhost:8787";

/** The server to reach and how to present the HUD token, both fixed at build time. An empty
 * token still builds (the dev server without .env); the server then refuses the plugin. */
export function parseConfig(serverUrl: string | undefined, hudToken: string | undefined): Config {
  const raw = serverUrl === undefined || serverUrl === "" ? DEFAULT_SERVER_URL : serverUrl;
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`VITE_SERVER_URL must be http or https, got ${raw}`);
  }
  const httpBase = url.origin;
  const socket = new URL("/ws/hud", httpBase);
  socket.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const token = hudToken ?? "";
  return {
    httpBase,
    socketUrl: socket.toString(),
    socketProtocols: hudSocketProtocols(token),
    apiHeaders: bearer(token),
  };
}
