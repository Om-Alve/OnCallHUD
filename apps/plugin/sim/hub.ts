import { randomBytes, randomInt } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  type BoardMessage,
  base64DecodedLength,
  type ClientMessage,
  type DeviceIdentity,
  HUD_SUBPROTOCOL,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  type PairClaimAnswer,
  type PairStartAnswer,
  parseClientMessage,
  type ServerMessage,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "@oncall-hud/protocol";
import { type WebSocket, WebSocketServer } from "ws";

export type Snapshot = BoardMessage;

/** Handles a request the hub itself does not know, or returns false to let it 404. */
export type ExtraRoute = (req: IncomingMessage, res: ServerResponse) => boolean;

/**
 * Stands in for apps/server on the wire: /ws/hud sends the current BOARD on connect and on SYNC,
 * and GET /api/incidents/active returns it, the same way the real server answers. It pairs devices
 * like the server (/pair/start, /pair/claim), except that the rig approves a code through
 * `approve` instead of the owner's routes, and like the server it refuses /ws/hud and /api without
 * a token it issued, so a scenario that gets this far proves the plugin presented one.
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
  /** Requests refused for a missing or unknown device token, as "METHOD path". */
  readonly refused: string[] = [];
  /** Sockets and /api requests (other than GET /api/device) that presented a token it issued. */
  readonly authorized = { sockets: 0, api: 0 };
  private snapshot: Snapshot;
  private readonly extraRoute: ExtraRoute | undefined;
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  /** By pairing id. */
  private readonly pairings = new Map<string, { code: string; name: string | null }>();
  private readonly devices = new Map<string, DeviceIdentity>();

  constructor(port: number, snapshot: Snapshot, extraRoute?: ExtraRoute) {
    this.port = port;
    this.snapshot = snapshot;
    this.extraRoute = extraRoute;
  }

  /** The codes waiting for approval, as the lens shows them. */
  pendingCodes(): string[] {
    return [...this.pairings.values()].filter((p) => p.name === null).map((p) => p.code);
  }

  /** The owner's approval, which the real server takes on /owner/api/pairings/approve. */
  approve(code: string, name: string): void {
    const pairing = [...this.pairings.values()].find((p) => p.code === code && p.name === null);
    if (pairing === undefined) throw new Error(`no pairing waits with code ${code}`);
    pairing.name = name;
  }

  /** A token for the rig's own requests. */
  issue(name: string): string {
    return this.mint(name).token;
  }

  private mint(name: string): { token: string; device: DeviceIdentity } {
    const token = randomBytes(32).toString("base64url");
    const device = { deviceId: `dev_${randomBytes(6).toString("hex")}`, name };
    this.devices.set(token, device);
    return { token, device };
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
      const token = tokenFromProtocols(req.headers["sec-websocket-protocol"]);
      if (token === undefined || !this.devices.has(token)) {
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

  private async pair(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("content-type", "application/json");
    if (path === PAIR_START_PATH) {
      const pairingId = randomBytes(32).toString("base64url");
      const code = newCode();
      this.pairings.set(pairingId, { code, name: null });
      const answer: PairStartAnswer = { pairingId, code, expiresInMs: 600_000, pollMs: 1000 };
      res.statusCode = 201;
      res.end(JSON.stringify(answer));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { pairingId } = JSON.parse(body || "{}") as { pairingId?: string };
    const pairing = pairingId === undefined ? undefined : this.pairings.get(pairingId);
    let answer: PairClaimAnswer;
    if (pairing === undefined || pairingId === undefined) answer = { status: "expired" };
    else if (pairing.name === null) answer = { status: "pending", expiresInMs: 600_000 };
    else {
      this.pairings.delete(pairingId);
      answer = { status: "approved", ...this.mint(pairing.name) };
    }
    res.end(JSON.stringify(answer));
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("access-control-allow-origin", "*");
    const path = new URL(req.url ?? "/", "http://hub").pathname;
    if (req.method === "OPTIONS" && (path.startsWith("/api/") || path.startsWith("/pair/"))) {
      res.setHeader("access-control-allow-methods", path.startsWith("/api/") ? "GET,POST" : "POST");
      res.setHeader(
        "access-control-allow-headers",
        path.startsWith("/api/") ? "Authorization" : "Content-Type",
      );
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method === "POST" && (path === PAIR_START_PATH || path === PAIR_CLAIM_PATH)) {
      void this.pair(path, req, res);
      return;
    }
    let device: DeviceIdentity | undefined;
    if (path.startsWith("/api/")) {
      const token = tokenFromAuthorization(req.headers.authorization);
      device = token === undefined ? undefined : this.devices.get(token);
      if (device === undefined) {
        this.refused.push(`${req.method} ${path}`);
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({ error: token === undefined ? "missing_token" : "unknown_device" }),
        );
        return;
      }
      if (path !== "/api/device") this.authorized.api += 1;
    }
    if (req.method === "GET" && path === "/api/device") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ device }));
      return;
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

/** A code in the server's alphabet; the hub keeps no expiry, since a scenario approves at once. */
function newCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

/** Milliseconds of 16 kHz 16-bit mono audio in a VOICE_TWEAK. */
export function voiceMs(message: ClientMessage): number {
  if (message.type !== "VOICE_TWEAK") return 0;
  return base64DecodedLength(message.pcmBase64) / 32;
}
