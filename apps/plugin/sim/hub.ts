import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  base64DecodedLength,
  HUD_SUBPROTOCOL,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "@oncall-hud/protocol";
import {
  type BoardMessage,
  type ClientMessage,
  parseClientMessage,
  type ServerMessage,
} from "@oncall-hud/protocol/v2";
import { type WebSocket, WebSocketServer } from "ws";

export type Snapshot = BoardMessage;

/** Handles a request the hub itself does not know, or returns false to let it 404. */
export type ExtraRoute = (req: IncomingMessage, res: ServerResponse) => boolean;

/**
 * Stands in for apps/server on the wire: /ws/hud sends the current BOARD on connect and on SYNC,
 * and GET /api/incidents/active returns it, the same way the real server answers. Like the server,
 * it refuses both without the HUD token, so a scenario that gets this far proves the plugin sent it.
 */
export interface Received {
  /** Date.now() when the frame arrived. */
  at: number;
  message: ClientMessage;
}

export class ScriptedHub {
  readonly port: number;
  readonly received: ClientMessage[] = [];
  readonly log: Received[] = [];
  readonly rejected: string[] = [];
  /** Requests refused for a missing or wrong HUD token, as "METHOD path". */
  readonly refused: string[] = [];
  /** Sockets and /api requests that presented the token. */
  readonly authorized = { sockets: 0, api: 0 };
  private snapshot: Snapshot;
  private readonly extraRoute: ExtraRoute | undefined;
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;

  private readonly token: string;

  constructor(port: number, snapshot: Snapshot, token: string, extraRoute?: ExtraRoute) {
    this.port = port;
    this.token = token;
    this.snapshot = snapshot;
    this.extraRoute = extraRoute;
  }

  get running(): boolean {
    return this.server !== null;
  }

  get clients(): number {
    return this.wss?.clients.size ?? 0;
  }

  setSnapshot(snapshot: Snapshot): void {
    this.snapshot = snapshot;
  }

  /** Makes `snapshot` current and pushes it to every connected client, as the server does. */
  show(snapshot: Snapshot): void {
    this.snapshot = snapshot;
    this.push(snapshot);
  }

  push(message: ServerMessage): void {
    for (const socket of this.wss?.clients ?? []) this.send(socket, message);
  }

  async start(): Promise<void> {
    if (this.server !== null) return;
    const server = createServer((req, res) => this.handle(req, res));
    const wss = new WebSocketServer({
      noServer: true,
      handleProtocols: (offered) => (offered.has(HUD_SUBPROTOCOL) ? HUD_SUBPROTOCOL : false),
    });
    server.on("upgrade", (req, socket, head) => {
      if (new URL(req.url ?? "/", "http://hub").pathname !== "/ws/hud") {
        socket.destroy();
        return;
      }
      if (tokenFromProtocols(req.headers["sec-websocket-protocol"]) !== this.token) {
        this.refused.push("GET /ws/hud");
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      this.authorized.sockets += 1;
      wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.wss = wss;
  }

  async stop(): Promise<void> {
    const server = this.server;
    const wss = this.wss;
    this.server = null;
    this.wss = null;
    if (server === null || wss === null) return;
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private accept(ws: WebSocket): void {
    this.send(ws, this.snapshot);
    ws.on("message", (data) => {
      const text = String(data);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        this.rejected.push(text);
        return;
      }
      const parsed = parseClientMessage(json);
      if (!parsed.ok) {
        this.rejected.push(text);
        return;
      }
      this.received.push(parsed.message);
      this.log.push({ at: Date.now(), message: parsed.message });
      if (parsed.message.type === "SYNC") this.send(ws, this.snapshot);
    });
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("access-control-allow-origin", "*");
    const path = new URL(req.url ?? "/", "http://hub").pathname;
    if (req.method === "OPTIONS" && path.startsWith("/api/")) {
      res.setHeader("access-control-allow-methods", "GET,POST");
      res.setHeader("access-control-allow-headers", "Authorization");
      res.statusCode = 204;
      res.end();
      return;
    }
    if (path.startsWith("/api/")) {
      if (tokenFromAuthorization(req.headers.authorization) !== this.token) {
        this.refused.push(`${req.method} ${path}`);
        res.statusCode = 401;
        res.end("missing or wrong HUD token");
        return;
      }
      this.authorized.api += 1;
    }
    if (req.method === "GET" && path === "/api/incidents/active") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(this.snapshot));
      return;
    }
    if (this.extraRoute?.(req, res)) return;
    res.statusCode = 404;
    res.end("not found");
  }
}

/** Milliseconds of 16 kHz 16-bit mono audio in a VOICE_TWEAK. */
export function voiceMs(message: ClientMessage): number {
  if (message.type !== "VOICE_TWEAK") return 0;
  return base64DecodedLength(message.pcmBase64) / 32;
}
