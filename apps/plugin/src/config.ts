export interface Config {
  httpBase: string;
  socketUrl: string;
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
  return { httpBase, socketUrl: socket.toString() };
}
