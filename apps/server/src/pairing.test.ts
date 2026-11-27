import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bearer,
  hudSocketProtocols,
  PAIRING_CODE_ALPHABET,
  parseServerMessage,
} from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadConfig } from "./config";
import { DeviceRegistry, FileDeviceStore, MemoryDeviceStore } from "./devices";
import { createFakePorts } from "./fakes";
import { approvePairing, listDevices, pairDevice, revokeDevice } from "./owner-client";
import { MAX_PENDING_PAIRINGS, PAIRING_TTL_MS, PairingDesk, STARTS_PER_MINUTE } from "./pairing";
import { type RunningServer, startServer } from "./server";
import { MemoryStateStore } from "./state";

const OWNER_SECRET = "owner-0123456789abcdef0123456789abcdef";
const running: RunningServer[] = [];
const sockets: WebSocket[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const server of running.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A server whose clock the test moves. */
async function start(devices = new DeviceRegistry(new MemoryDeviceStore(), () => clock.now)) {
  const config = loadConfig({
    SENTRY_WEBHOOK_SECRET: "test-secret",
    OWNER_SECRET,
    PORT: "0",
    FAKE_AGENT_STEP_MS: "0",
  });
  const logged: string[] = [];
  const server = await startServer(config, {
    ports: createFakePorts({ stepMs: 0 }),
    devices,
    now: () => clock.now,
    state: new MemoryStateStore(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: (message) => logged.push(message),
  });
  running.push(server);
  return { url: server.url, logged };
}

const clock = { now: Date.parse("2026-11-27T09:00:00Z") };

async function post(url: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function startPairing(url: string) {
  const started = await post(`${url}/pair/start`);
  expect(started.status).toBe(201);
  return started.body as { pairingId: string; code: string; expiresInMs: number };
}

const claim = (url: string, pairingId: string) => post(`${url}/pair/claim`, { pairingId });

/** The status an upgrade gets: 101 when it opened, else the HTTP status. */
function upgrade(url: string, token: string): Promise<{ status: number; first: Promise<unknown> }> {
  const socket = new WebSocket(`${url.replace("http", "ws")}/ws/hud`, hudSocketProtocols(token));
  sockets.push(socket);
  socket.on("error", () => {});
  const first = new Promise<unknown>((resolve) =>
    socket.once("message", (data) => resolve(JSON.parse(String(data)))),
  );
  return new Promise((resolve) => {
    socket.once("open", () => resolve({ status: 101, first }));
    socket.once("unexpected-response", (_request, response) =>
      resolve({ status: response.statusCode ?? 0, first }),
    );
  });
}

describe("pairing over HTTP and the socket", () => {
  it("gives the device its token once the owner approves its code, and the token opens the socket", async () => {
    const { url } = await start();
    const { pairingId, code, expiresInMs } = await startPairing(url);
    expect(code).toMatch(new RegExp(`^[${PAIRING_CODE_ALPHABET}]{8}$`));
    expect(expiresInMs).toBe(PAIRING_TTL_MS);

    expect(await claim(url, pairingId)).toEqual({
      status: 200,
      body: { status: "pending", expiresInMs: PAIRING_TTL_MS },
    });

    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
    expect(await approvePairing(url, OWNER_SECRET, typed, "Rahul's G2")).toEqual({
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      name: "Rahul's G2",
    });

    const approved = await claim(url, pairingId);
    expect(approved).toEqual({
      status: 200,
      body: {
        status: "approved",
        token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        device: { deviceId: expect.stringMatching(/^dev_[0-9a-f]{12}$/), name: "Rahul's G2" },
      },
    });
    // Single use: the pairing is gone once collected.
    expect((await claim(url, pairingId)).body).toEqual({ status: "expired" });

    const token = approved.body.token as string;
    const { status, first } = await upgrade(url, token);
    expect(status).toBe(101);
    expect(parseServerMessage(await first)).toMatchObject({ ok: true, message: { type: "BOARD" } });

    clock.now += 5_000;
    expect(await listDevices(url, OWNER_SECRET)).toEqual([
      {
        deviceId: (approved.body.device as { deviceId: string }).deviceId,
        name: "Rahul's G2",
        pairedAt: clock.now - 5_000,
        lastSeenAt: clock.now - 5_000,
        connected: 1,
      },
    ]);
  });

  it("tells an unapproved device nothing about incidents", async () => {
    const { url } = await start();
    const { pairingId, code } = await startPairing(url);
    for (const secret of [pairingId, code]) {
      expect((await fetch(`${url}/api/incidents/active`, { headers: bearer(secret) })).status).toBe(
        401,
      );
      expect((await upgrade(url, secret)).status).toBe(401);
    }
    expect(Object.keys((await claim(url, pairingId)).body).sort()).toEqual([
      "expiresInMs",
      "status",
    ]);
  });

  it("lets a code expire unclaimed, and an approval after that finds nothing", async () => {
    const { url } = await start();
    const { pairingId, code } = await startPairing(url);
    clock.now += PAIRING_TTL_MS;
    expect((await claim(url, pairingId)).body).toEqual({ status: "expired" });
    await expect(approvePairing(url, OWNER_SECRET, code, "Late G2")).rejects.toThrow(
      "No pairing is waiting with that code; it may have expired.",
    );
  });

  it("lets an approved code expire if the device never collects it", async () => {
    const { url } = await start();
    const { pairingId, code } = await startPairing(url);
    await approvePairing(url, OWNER_SECRET, code, "Rahul's G2");
    clock.now += PAIRING_TTL_MS;
    expect((await claim(url, pairingId)).body).toEqual({ status: "expired" });
    expect(await listDevices(url, OWNER_SECRET)).toEqual([]);
  });

  it("approves a code once", async () => {
    const { url } = await start();
    const { code } = await startPairing(url);
    await approvePairing(url, OWNER_SECRET, code, "Rahul's G2");
    await expect(approvePairing(url, OWNER_SECRET, code, "Other G2")).rejects.toThrow(
      "That code is already approved as Rahul's G2.",
    );
  });

  it("refuses a code that cannot be one and a name that would be markup", async () => {
    const { url } = await start();
    const { code } = await startPairing(url);
    await expect(approvePairing(url, OWNER_SECRET, "K7QM-4XH0", "G2")).rejects.toThrow(
      "A code is 8 letters and digits, such as K7QM-4XHT.",
    );
    await expect(approvePairing(url, OWNER_SECRET, code, "<!channel>")).rejects.toThrow(
      "the name may not hold control characters",
    );
  });

  it("limits how often one address asks for a code", async () => {
    const { url } = await start();
    for (let i = 0; i < STARTS_PER_MINUTE; i++) await startPairing(url);
    const refused = await post(`${url}/pair/start`);
    expect(refused).toEqual({
      status: 429,
      body: { error: "too_many_pairings", retryInMs: 60_000 },
    });
    clock.now += 60_000;
    expect((await post(`${url}/pair/start`)).status).toBe(201);
  });

  it("refuses the owner routes without the owner secret, and stops trying after ten wrong ones", async () => {
    const { url, logged } = await start();
    const { code } = await startPairing(url);
    const wrong = bearer("not-the-owner-secret-0123456789abcdef");
    for (const headers of [{}, wrong, bearer(code)]) {
      expect(
        await post(`${url}/owner/api/pairings/approve`, { code, name: "G2" }, headers),
      ).toEqual({ status: 401, body: { error: "missing or wrong owner secret" } });
    }
    for (let i = 3; i < 10; i++) await post(`${url}/owner/api/devices/dev_x/revoke`, {}, wrong);
    const locked = await post(
      `${url}/owner/api/pairings/approve`,
      { code, name: "G2" },
      {
        ...bearer(OWNER_SECRET),
      },
    );
    expect(locked.status).toBe(429);
    clock.now += 60_000;
    expect(await approvePairing(url, OWNER_SECRET, code, "G2")).toMatchObject({ name: "G2" });
    expect(logged.join("\n")).not.toContain(OWNER_SECRET);
    expect(logged.join("\n")).not.toContain(code);
  });

  it("serves the owner page without a secret, and the page holds none", async () => {
    const { url } = await start();
    const response = await fetch(`${url}/owner`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const page = await response.text();
    expect(page).toContain("/owner/api/pairings/approve");
    expect(page).not.toContain(OWNER_SECRET);
  });

  it("revokes from the owner API, and the device list forgets it", async () => {
    const { url } = await start();
    const paired = await pairDevice(url, OWNER_SECRET, "Rahul's G2");
    await revokeDevice(url, OWNER_SECRET, paired.device.deviceId);
    expect(await listDevices(url, OWNER_SECRET)).toEqual([]);
    await expect(revokeDevice(url, OWNER_SECRET, paired.device.deviceId)).rejects.toThrow(
      `No paired device ${paired.device.deviceId}.`,
    );
  });

  it("keeps devices across a restart, as hashes, revoked ones still refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-devices-"));
    dirs.push(dir);
    const file = join(dir, "devices.json");
    const first = await start(new DeviceRegistry(new FileDeviceStore(file), () => clock.now));
    const kept = await pairDevice(first.url, OWNER_SECRET, "Rahul's G2");
    const gone = await pairDevice(first.url, OWNER_SECRET, "Lost G2");
    await revokeDevice(first.url, OWNER_SECRET, gone.device.deviceId);
    await running.pop()?.close();

    const stored = readFileSync(file, "utf8");
    expect(stored).not.toContain(kept.token);
    expect(stored).not.toContain(gone.token);

    const second = await start(new DeviceRegistry(new FileDeviceStore(file), () => clock.now));
    expect((await upgrade(second.url, kept.token)).status).toBe(101);
    const refused = await fetch(`${second.url}/api/incidents/active`, {
      headers: bearer(gone.token),
    });
    expect([refused.status, await refused.json()]).toEqual([401, { error: "device_revoked" }]);
    expect((await listDevices(second.url, OWNER_SECRET)).map((d) => d.name)).toEqual([
      "Rahul's G2",
    ]);
  });
});

const serverDir = fileURLToPath(new URL("../", import.meta.url));

/** Runs an owner script the way pnpm does, with only OWNER_SECRET in its environment. */
function script(name: string, args: string[]): Promise<{ code: number | null; output: string }> {
  const child = spawn(`${serverDir}node_modules/.bin/tsx`, [`scripts/${name}.ts`, ...args], {
    cwd: serverDir,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OWNER_SECRET },
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  return new Promise((resolve) => child.on("exit", (code) => resolve({ code, output })));
}

describe("the owner's scripts", () => {
  it("approve a code, list the device and revoke it", async () => {
    const { url } = await start();
    const { pairingId, code } = await startPairing(url);
    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
    expect(await script("pair", [shown, "--name", "Rahul's G2", "--server", url])).toEqual({
      code: 0,
      output: `Approved ${shown} as Rahul's G2. The glasses collect their token and connect within a few seconds.\n`,
    });
    const claimed = await claim(url, pairingId);
    const { deviceId } = claimed.body.device as { deviceId: string };

    const listed = await script("devices", ["list", "--server", url]);
    expect(listed.code).toBe(0);
    expect(listed.output).toMatch(
      new RegExp(`^${deviceId}  Rahul's G2  paired .+  last seen never\n$`),
    );

    expect(await script("devices", ["revoke", deviceId, "--server", url])).toEqual({
      code: 0,
      output: `Revoked ${deviceId}. Its socket is closed; it must pair again.\n`,
    });
    expect(await script("pair", [shown, "--name", "Again", "--server", url])).toEqual({
      code: 1,
      output: "pair: No pairing is waiting with that code; it may have expired.\n",
    });
  }, 30_000);
});

describe("the pairing desk", () => {
  it("holds at most a few pairings at once, from any number of addresses", () => {
    const now = () => clock.now;
    const desk = new PairingDesk(new DeviceRegistry(new MemoryDeviceStore(), now), now);
    const codes = new Set<string>();
    for (let i = 0; i < MAX_PENDING_PAIRINGS; i++) {
      const started = desk.start(`10.0.0.${i}`);
      if (!started.ok) throw new Error("refused too early");
      codes.add(started.answer.code);
    }
    expect(codes.size).toBe(MAX_PENDING_PAIRINGS);
    expect(desk.start("10.0.1.1")).toEqual({ ok: false, retryInMs: PAIRING_TTL_MS });
    clock.now += PAIRING_TTL_MS;
    expect(desk.start("10.0.1.1").ok).toBe(true);
  });
});
