import { createHash, timingSafeEqual } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import {
  DeviceNameSchema,
  formatPairingCode,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
  PairClaimRequestSchema,
  parsePairingCode,
  tokenFromAuthorization,
} from "@oncall-hud/protocol";
import type { Context, Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { DeviceRegistry } from "./devices";
import { OWNER_PAGE, OWNER_PAGE_HEADERS } from "./owner-page";
import { type PairingDesk, RateLimiter } from "./pairing";

/** Wrong owner secrets per client address per minute before the owner routes answer 429. */
export const OWNER_FAILURES_PER_MINUTE = 10;
/** /pair/claim polls per client address per minute. */
const CLAIMS_PER_MINUTE = 120;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares in constant time; hashing first makes the lengths equal. */
export function secretMatches(offered: string | undefined, expected: string): boolean {
  return offered !== undefined && timingSafeEqual(digest(offered), digest(expected));
}

/** The peer address. Behind the tunnel every request comes from the tunnel's own address, so the
 * per-address limits there are one shared limit. */
function clientOf(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

const ApproveSchema = z.object({ code: z.string(), name: DeviceNameSchema });

export interface AuthRoutesOptions {
  devices: DeviceRegistry;
  desk: PairingDesk;
  ownerSecret: string;
  now: () => number;
  /** Open sockets per device id. */
  connected: (deviceId: string) => number;
  log: (message: string) => void;
}

/**
 * The routes a device without a token may call (/pair/*: a code and, once the owner approved it,
 * the token), and the owner's routes behind OWNER_SECRET (/owner/api/*: approve a code, list and
 * revoke devices). Neither says anything about incidents.
 */
export function mountAuthRoutes(app: Hono, options: AuthRoutesOptions): void {
  const { devices, desk, ownerSecret, now, connected, log } = options;
  const claims = new RateLimiter(CLAIMS_PER_MINUTE, 60_000, now);
  const ownerFailures = new RateLimiter(OWNER_FAILURES_PER_MINUTE, 60_000, now);

  app.use("/pair/*", cors({ origin: "*", allowMethods: ["POST"], allowHeaders: ["Content-Type"] }));

  app.post(PAIR_START_PATH, (c) => {
    const started = desk.start(clientOf(c));
    if (!started.ok) {
      log("pairing: refused a start (rate limit or too many waiting)");
      return c.json({ error: "too_many_pairings", retryInMs: started.retryInMs }, 429);
    }
    log("pairing: issued a code");
    return c.json(started.answer, 201);
  });

  app.post(PAIR_CLAIM_PATH, async (c) => {
    const limited = claims.take(clientOf(c));
    if (!limited.ok)
      return c.json({ error: "too_many_requests", retryInMs: limited.retryInMs }, 429);
    const request = PairClaimRequestSchema.safeParse(await jsonBody(c));
    if (!request.success) return c.json({ error: "body must be {pairingId}" }, 400);
    const answer = desk.claim(request.data.pairingId);
    if (answer.status === "approved") {
      log(`pairing: ${answer.device.deviceId} (${answer.device.name}) collected its token`);
    }
    return c.json(answer);
  });

  app.get("/owner", (c) => c.body(OWNER_PAGE, 200, OWNER_PAGE_HEADERS));

  app.use("/owner/api/*", async (c, next) => {
    const client = clientOf(c);
    const blocked = ownerFailures.over(client);
    if (blocked !== undefined) {
      return c.json(
        { error: "too many wrong owner secrets; wait a minute", retryInMs: blocked },
        429,
      );
    }
    if (secretMatches(tokenFromAuthorization(c.req.header("authorization")), ownerSecret)) {
      await next();
      return;
    }
    ownerFailures.take(client);
    log("owner: refused a request with a missing or wrong owner secret");
    return c.json({ error: "missing or wrong owner secret" }, 401);
  });

  app.post("/owner/api/pairings/approve", async (c) => {
    const body = ApproveSchema.safeParse(await jsonBody(c));
    if (!body.success) return c.json({ error: z.prettifyError(body.error) }, 400);
    const code = parsePairingCode(body.data.code);
    if (code === undefined) {
      return c.json({ error: "A code is 8 letters and digits, such as K7QM-4XHT." }, 400);
    }
    const approved = desk.approve(code, body.data.name);
    if (!approved.ok) return c.json({ error: approved.error }, 404);
    log(`owner: approved a pairing as ${approved.name}`);
    return c.json({ approved: { code: formatPairingCode(code), name: approved.name } });
  });

  app.get("/owner/api/devices", (c) =>
    c.json({
      devices: devices
        .list()
        .map((device) => ({ ...device, connected: connected(device.deviceId) })),
    }),
  );

  app.post("/owner/api/devices/:deviceId/revoke", (c) => {
    const deviceId = c.req.param("deviceId");
    if (!devices.revoke(deviceId)) return c.json({ error: `No paired device ${deviceId}.` }, 404);
    log(`owner: revoked ${deviceId}`);
    return c.json({ revoked: deviceId });
  });
}
