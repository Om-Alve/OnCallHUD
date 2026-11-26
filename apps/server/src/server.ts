import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import {
  CLIENT_FRAME_MAX_BYTES,
  HUD_SUBPROTOCOL,
  parseClientMessage,
  type ServerMessage,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "@oncall-hud/protocol";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type WebSocket, WebSocketServer } from "ws";
import type { Config } from "./config";
import { crashBurst } from "./demo-crash";
import { IncidentService, type IncidentServiceOptions, type Logger } from "./incident-service";
import { loadFixtureAlert, parseSentryEventAlert, verifySentrySignature } from "./sentry";

const HUD_PATH = "/ws/hud";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares in constant time; hashing first makes the lengths equal. */
export function tokenMatches(offered: string | undefined, expected: string): boolean {
  return offered !== undefined && timingSafeEqual(digest(offered), digest(expected));
}

/** Whether an upgrade request offers the HUD subprotocol and the right token. */
function upgradeAllowed(request: IncomingMessage, token: string): boolean {
  const header = request.headers["sec-websocket-protocol"];
  const offered = header?.split(",").map((entry) => entry.trim()) ?? [];
  return offered.includes(HUD_SUBPROTOCOL) && tokenMatches(tokenFromProtocols(header), token);
}

export function createApp(service: IncidentService, config: Config, log: Logger = () => {}): Hono {
  // The recorded event's time is days old; a fake incident has no real first sighting.
  const { firstSeenAt: _, ...fixtureAlert } = loadFixtureAlert();
  const app = new Hono();
  // Any origin: the phone WebView's origin is not known without hardware, and no browser sends
  // the bearer token on its own, so a page elsewhere gains nothing from reading these answers.
  app.use(
    "/api/*",
    cors({ origin: "*", allowMethods: ["GET", "POST"], allowHeaders: ["Authorization"] }),
  );
  app.use("/api/*", async (c, next) => {
    if (!tokenMatches(tokenFromAuthorization(c.req.header("authorization")), config.hudToken)) {
      return c.json({ error: "missing or wrong HUD token" }, 401);
    }
    await next();
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.get("/api/incidents/active", (c) => c.json(service.snapshot()));

  app.post("/webhooks/sentry", async (c) => {
    const rawBody = await c.req.text();
    const signature = c.req.header("sentry-hook-signature");
    if (!verifySentrySignature(rawBody, signature, config.sentryWebhookSecret)) {
      log("sentry webhook: invalid signature");
      return c.json({ error: "invalid signature" }, 401);
    }
    const resource = c.req.header("sentry-hook-resource");
    log(`sentry webhook: ${resource ?? "no resource"}`);
    if (resource !== "event_alert") {
      return c.json({ ignored: resource ?? "missing Sentry-Hook-Resource" }, 202);
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return c.json({ error: "body is not JSON" }, 400);
    }
    const parsed = parseSentryEventAlert(body);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    return c.json(service.openFromAlert(parsed.alert), 202);
  });

  // Live mode only crashes the demo app; the incident opens when Sentry's webhook arrives.
  app.post("/api/demo/trigger-crash", async (c) => {
    if (!config.demoApp)
      return c.json({ mode: "fake", ...service.openFromAlert(fixtureAlert) }, 202);
    const crashes = await crashBurst(config.demoApp);
    if (crashes === 0) {
      return c.json({ mode: "live", crashes, error: `no crash from ${config.demoApp.url}` }, 502);
    }
    return c.json({ mode: "live", crashes }, 202);
  });

  return app;
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function attachHud(wss: WebSocketServer, service: IncidentService): void {
  service.subscribe((message) => {
    for (const socket of wss.clients) send(socket, message);
  });
  wss.on("connection", (socket) => {
    send(socket, service.snapshot());
    socket.on("message", (data) => {
      let frame: unknown;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        send(socket, { type: "ERROR", code: "bad_frame", message: "Frame is not JSON" });
        return;
      }
      const parsed = parseClientMessage(frame);
      if (!parsed.ok) {
        send(socket, { type: "ERROR", code: "bad_frame", message: parsed.error });
        return;
      }
      if (parsed.message.type === "SYNC") {
        send(socket, service.snapshot());
        return;
      }
      if (parsed.message.type === "VOICE_TWEAK") {
        void service.voiceTweak(parsed.message).then((result) => {
          if (!result.ok)
            send(socket, { type: "ERROR", code: result.code, message: result.message });
        });
        return;
      }
      const result = service.command(parsed.message);
      if (!result.ok) send(socket, { type: "ERROR", code: result.code, message: result.message });
    });
  });
}

export interface RunningServer {
  url: string;
  service: IncidentService;
  close(): Promise<void>;
}

export function startServer(
  config: Config,
  options: Omit<IncidentServiceOptions, "services" | "handles">,
): Promise<RunningServer> {
  const service = new IncidentService({
    ...options,
    services: config.services,
    handles: config.handles,
  });
  const app = createApp(service, config, options.log);
  const server = createServer(getRequestListener(app.fetch));
  // ws defaults to 100 MiB; the largest legal frame is a VOICE_TWEAK at its cap.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: CLIENT_FRAME_MAX_BYTES,
    // Only HUD_SUBPROTOCOL is answered, so the token never comes back in a response header.
    handleProtocols: (offered) => (offered.has(HUD_SUBPROTOCOL) ? HUD_SUBPROTOCOL : false),
  });
  attachHud(wss, service);

  server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://localhost").pathname !== HUD_PATH) {
      socket.destroy();
      return;
    }
    if (!upgradeAllowed(request, config.hudToken)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  return new Promise((resolve) => {
    server.listen(config.port, () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://localhost:${port}`,
        service,
        close: () =>
          new Promise((done) => {
            for (const socket of wss.clients) socket.terminate();
            wss.close();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
