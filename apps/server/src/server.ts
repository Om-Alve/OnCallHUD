import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import {
  CLIENT_FRAME_MAX_BYTES,
  HUD_SUBPROTOCOL,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "@oncall-hud/protocol";
import { parseClientMessage, type ServerMessage } from "@oncall-hud/protocol/v2";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Config } from "./config";
import { DemoCrashSchema, demoAlert } from "./demo-alerts";
import { crashBurst } from "./demo-crash";
import {
  type CommandResult,
  IncidentService,
  type IncidentServiceOptions,
  type Logger,
} from "./incident-service";
import { parseSentryEventAlert, verifySentrySignature } from "./sentry";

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

  // The whole board; the path is the one the plugin hydrates from.
  app.get("/api/incidents/active", (c) => c.json(service.board()));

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
    return c.json(service.receiveAlert(parsed.alert), 202);
  });

  // Live mode only crashes the demo app; the incident opens when Sentry's webhook arrives. Fake
  // mode takes {"crash": "checkout" | "checkout-preview" | "inventory"}, checkout by default.
  app.post("/api/demo/trigger-crash", async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try {
      body = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return c.json({ error: "body is not JSON" }, 400);
    }
    const crash = z.object({ crash: DemoCrashSchema.default("checkout") }).safeParse(body);
    if (!crash.success) return c.json({ error: z.prettifyError(crash.error) }, 400);
    if (!config.demoApp) {
      return c.json(
        {
          mode: "fake",
          crash: crash.data.crash,
          ...service.receiveAlert(demoAlert(crash.data.crash)),
        },
        202,
      );
    }
    if (crash.data.crash !== "checkout") {
      return c.json({ error: `the demo app has only the checkout crash` }, 400);
    }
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

function refused(socket: WebSocket, result: CommandResult): void {
  if (result.ok) return;
  send(socket, {
    type: "ERROR",
    code: result.code,
    message: result.message,
    ...(result.incidentId === undefined ? {} : { incidentId: result.incidentId }),
  });
}

function attachHud(wss: WebSocketServer, service: IncidentService): void {
  service.subscribe((message) => {
    for (const socket of wss.clients) send(socket, message);
  });
  wss.on("connection", (socket) => {
    send(socket, service.board());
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
        send(socket, service.board());
        return;
      }
      if (parsed.message.type === "VOICE_TWEAK") {
        void service.voiceTweak(parsed.message).then((result) => refused(socket, result));
        return;
      }
      refused(socket, service.command(parsed.message));
    });
  });
}

export interface RunningServer {
  url: string;
  service: IncidentService;
  close(): Promise<void>;
}

export async function startServer(
  config: Config,
  options: Omit<
    IncidentServiceOptions,
    "services" | "handles" | "repository" | "maxAgents" | "watch"
  >,
): Promise<RunningServer> {
  const service = new IncidentService({
    ...options,
    services: config.services,
    handles: config.handles,
    repository: config.repository,
    maxAgents: config.maxAgents,
    watch: config.watch,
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
  await service.start();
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
            service.stop();
            for (const socket of wss.clients) socket.terminate();
            wss.close();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
