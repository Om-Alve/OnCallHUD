import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import {
  type AuthRefusal,
  CLIENT_FRAME_MAX_BYTES,
  DEVICE_REVOKED_CLOSE_CODE,
  type DeviceIdentity,
  HUD_SUBPROTOCOL,
  parseClientMessage,
  type ServerMessage,
  tokenFromAuthorization,
  tokenFromProtocols,
} from "@oncall-hud/protocol";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { type AuthRoutesOptions, mountAuthRoutes } from "./auth-routes";
import type { Config } from "./config";
import { DemoCrashSchema, demoAlert } from "./demo-alerts";
import { crashBurst, LiveCrashSchema } from "./demo-crash";
import type { DeviceRegistry } from "./devices";
import {
  type CommandResult,
  IncidentService,
  type IncidentServiceOptions,
  type Logger,
} from "./incident-service";
import {
  ONCALL_PAGE,
  ONCALL_PAGE_HEADERS,
  ONCALL_PAGE_PATH,
  ONCALL_VIEW_PATH,
  oncallPageUrl,
} from "./oncall-page";
import { oncallView } from "./oncall-view";
import { PairingDesk } from "./pairing";
import { parseSentryEventAlert, verifySentrySignature } from "./sentry";

const HUD_PATH = "/ws/hud";

/** The device an upgrade request's token belongs to, or why there is none. A request that does not
 * offer the HUD subprotocol is refused like one without a token. */
function upgradeDevice(
  request: IncomingMessage,
  devices: DeviceRegistry,
): { ok: true; device: DeviceIdentity } | { ok: false; refusal: AuthRefusal } {
  const header = request.headers["sec-websocket-protocol"];
  const offered = header?.split(",").map((entry) => entry.trim()) ?? [];
  if (!offered.includes(HUD_SUBPROTOCOL)) return { ok: false, refusal: "missing_token" };
  return devices.authenticate(tokenFromProtocols(header));
}

type AppEnv = { Variables: { device: DeviceIdentity } };

type AppAuth = Omit<AuthRoutesOptions, "ownerSecret" | "log">;

function createApp(
  service: IncidentService,
  config: Config,
  auth: AppAuth,
  log: Logger,
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  // Any origin: the phone WebView's origin is not known without hardware, and no browser sends
  // the bearer token on its own, so a page elsewhere gains nothing from reading these answers.
  app.use(
    "/api/*",
    cors({ origin: "*", allowMethods: ["GET", "POST"], allowHeaders: ["Authorization"] }),
  );
  app.use("/api/*", async (c, next) => {
    const authenticated = auth.devices.authenticate(
      tokenFromAuthorization(c.req.header("authorization")),
    );
    if (!authenticated.ok) return c.json({ error: authenticated.refusal }, 401);
    c.set("device", authenticated.device);
    await next();
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  const pairing = new Hono();
  mountAuthRoutes(pairing, { ...auth, ownerSecret: config.ownerSecret, log });
  app.route("/", pairing);

  // Who the presented token belongs to; the plugin asks when its socket is refused.
  app.get("/api/device", (c) => c.json({ device: c.get("device") }));

  // The whole board; the path is the one the plugin hydrates from.
  app.get("/api/incidents/active", (c) => c.json(service.board()));

  // The phone page holds no secret, so anyone may load it; what it draws is behind the token.
  app.get(ONCALL_PAGE_PATH, (c) => c.body(ONCALL_PAGE, 200, ONCALL_PAGE_HEADERS));
  app.get(ONCALL_VIEW_PATH, (c) => c.json(oncallView(service.board())));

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

  // Live mode only crashes a demo app, {"crash": "checkout" | "cart-quantity" | "currency" |
  // "inventory"}; the incident opens when Sentry reports it. Fake mode takes {"crash": "checkout" |
  // "checkout-preview" | "inventory"}. Both default to checkout.
  app.post("/api/demo/trigger-crash", async (c) => {
    const text = await c.req.text();
    let body: unknown = {};
    try {
      body = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return c.json({ error: "body is not JSON" }, 400);
    }
    if (!config.demoApp) {
      const crash = z.object({ crash: DemoCrashSchema.default("checkout") }).safeParse(body);
      if (!crash.success) return c.json({ error: z.prettifyError(crash.error) }, 400);
      return c.json(
        {
          mode: "fake",
          crash: crash.data.crash,
          ...service.receiveAlert(demoAlert(crash.data.crash)),
        },
        202,
      );
    }
    const live = z.object({ crash: LiveCrashSchema.default("checkout") }).safeParse(body);
    if (!live.success) return c.json({ error: z.prettifyError(live.error) }, 400);
    const crash = live.data.crash;
    const { inventoryUrl, ...demoApp } = config.demoApp;
    const url = crash === "inventory" ? inventoryUrl : demoApp.url;
    if (url === undefined) {
      return c.json({ error: "DEMO_APP_URL names no inventory-api to crash" }, 400);
    }
    const crashes = await crashBurst({ ...demoApp, url, crash });
    if (crashes === 0) {
      return c.json({ mode: "live", crash, crashes, error: `no crash from ${url}` }, 502);
    }
    return c.json({ mode: "live", crash, crashes }, 202);
  });

  return app;
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function sendRefusal(socket: WebSocket, result: CommandResult): void {
  if (result.ok) return;
  send(socket, {
    type: "ERROR",
    code: result.code,
    message: result.message,
    incidentId: result.incidentId,
  });
}

/** The open sockets and the device each one authenticated as. */
type Sockets = Map<WebSocket, DeviceIdentity>;

function attachHud(
  wss: WebSocketServer,
  service: IncidentService,
  devices: DeviceRegistry,
  sockets: Sockets,
): void {
  service.subscribe((message) => {
    for (const socket of sockets.keys()) send(socket, message);
  });
  devices.onRevoke((deviceId) => {
    for (const [socket, device] of sockets) {
      if (device.deviceId === deviceId) socket.close(DEVICE_REVOKED_CLOSE_CODE, "device_revoked");
    }
  });
  wss.on("connection", (socket: WebSocket, device: DeviceIdentity) => {
    sockets.set(socket, device);
    socket.on("close", () => sockets.delete(socket));
    send(socket, service.board());
    socket.on("message", (data) => {
      devices.seen(device.deviceId);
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
      // The identity is the socket's, whatever the frame claims.
      const command = { ...parsed.message, device };
      if (command.type === "VOICE_TWEAK") {
        const { incidentId, take } = command;
        void service.voiceTweak(command).then((heard) => {
          if (!heard.ok) sendRefusal(socket, heard);
          else send(socket, { type: "TRANSCRIPT", incidentId, take, transcript: heard.transcript });
        });
        return;
      }
      sendRefusal(socket, service.command(command));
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
    "services" | "handles" | "repositories" | "maxAgents" | "watch" | "phonePage"
  > & { devices: DeviceRegistry },
): Promise<RunningServer> {
  const sockets: Sockets = new Map();
  const { serverUrl } = config;
  const service = new IncidentService({
    ...options,
    services: config.services,
    handles: config.handles,
    repositories: config.repositories,
    maxAgents: config.maxAgents,
    watch: config.watch,
    ...(serverUrl !== undefined && {
      phonePage: (incidentId: string) => ({
        url: oncallPageUrl(serverUrl, incidentId),
        deviceConnected: sockets.size > 0,
      }),
    }),
  });
  const { devices } = options;
  const auth: AppAuth = {
    devices,
    desk: new PairingDesk(devices, options.now),
    connected: (deviceId) => [...sockets.values()].filter((d) => d.deviceId === deviceId).length,
    now: options.now,
  };
  const app = createApp(service, config, auth, options.log);
  const server = createServer(getRequestListener(app.fetch));
  // ws defaults to 100 MiB; the largest legal frame is a VOICE_TWEAK at its cap.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: CLIENT_FRAME_MAX_BYTES,
    // Only HUD_SUBPROTOCOL is answered, so the token never comes back in a response header.
    handleProtocols: (offered) => (offered.has(HUD_SUBPROTOCOL) ? HUD_SUBPROTOCOL : false),
  });
  await service.start();
  attachHud(wss, service, devices, sockets);

  server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://localhost").pathname !== HUD_PATH) {
      socket.destroy();
      return;
    }
    const authenticated = upgradeDevice(request, devices);
    if (!authenticated.ok) {
      const body = JSON.stringify({ error: authenticated.refusal });
      socket.end(
        `HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
      );
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) =>
      wss.emit("connection", ws, authenticated.device),
    );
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
