import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AuthRefusal, DeviceIdentity } from "@oncall-hud/protocol";
import { z } from "zod";

const DeviceRecordSchema = z.strictObject({
  deviceId: z.string().min(1),
  name: z.string().min(1),
  /** SHA-256 of the token, hex. The token itself is never stored. */
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  pairedAt: z.number(),
  lastSeenAt: z.number().nullable(),
  /** Kept after a revoke, so a device presenting the token can be told why it was refused. */
  revokedAt: z.number().nullable(),
});
type DeviceRecord = z.infer<typeof DeviceRecordSchema>;

const DevicesFileSchema = z.strictObject({
  version: z.literal(1),
  devices: z.array(DeviceRecordSchema),
});

/** What the owner sees of a device. */
export interface DeviceSummary {
  deviceId: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number | null;
}

export type Authenticated =
  | { ok: true; device: DeviceIdentity }
  | { ok: false; refusal: AuthRefusal };

/** Where the device list lives between restarts. */
export interface DeviceStore {
  load(): DeviceRecord[];
  save(devices: DeviceRecord[]): void;
}

export class MemoryDeviceStore implements DeviceStore {
  private devices: DeviceRecord[] = [];

  load(): DeviceRecord[] {
    return this.devices;
  }

  save(devices: DeviceRecord[]): void {
    this.devices = devices;
  }
}

/** A JSON file replaced atomically (write, then rename) on every save, mode 600. */
export class FileDeviceStore implements DeviceStore {
  constructor(private readonly path: string) {}

  load(): DeviceRecord[] {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch {
      return [];
    }
    // A file that does not parse stops the server: starting with no devices would silently
    // unpair every pair of glasses, and starting anyway could not tell revoked tokens apart.
    const parsed = DevicesFileSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      throw new Error(`${this.path} is not a device list: ${z.prettifyError(parsed.error)}`);
    }
    return parsed.data.devices;
  }

  save(devices: DeviceRecord[]): void {
    const temporary = `${this.path}.${process.pid}.tmp`;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(temporary, `${JSON.stringify({ version: 1, devices })}\n`, { mode: 0o600 });
    renameSync(temporary, this.path);
  }
}

const hash = (token: string) => createHash("sha256").update(token).digest();

/** Last seen is written to the store at most this often per device; the list reads memory. */
const LAST_SEEN_WRITE_MS = 60_000;

/** The paired devices: who each token belongs to, and which were revoked. */
export class DeviceRegistry {
  private devices: DeviceRecord[];
  private readonly revokeListeners = new Set<(deviceId: string) => void>();
  private readonly lastWritten = new Map<string, number>();

  constructor(
    private readonly store: DeviceStore,
    private readonly now: () => number,
  ) {
    this.devices = store.load();
  }

  /** A new device with a fresh token. The token is returned once and kept only as its hash. */
  pair(name: string): { token: string; device: DeviceIdentity } {
    const token = randomBytes(32).toString("base64url");
    const deviceId = `dev_${randomBytes(6).toString("hex")}`;
    this.devices = [
      ...this.devices,
      {
        deviceId,
        name,
        tokenHash: hash(token).toString("hex"),
        pairedAt: this.now(),
        lastSeenAt: null,
        revokedAt: null,
      },
    ];
    this.store.save(this.devices);
    return { token, device: { deviceId, name } };
  }

  /** Compares the token's hash with every device's in constant time, and marks it seen. */
  authenticate(token: string | undefined): Authenticated {
    if (token === undefined) return { ok: false, refusal: "missing_token" };
    const offered = hash(token);
    let found: DeviceRecord | undefined;
    for (const device of this.devices) {
      if (timingSafeEqual(offered, Buffer.from(device.tokenHash, "hex"))) found = device;
    }
    if (found === undefined) return { ok: false, refusal: "unknown_device" };
    if (found.revokedAt !== null) return { ok: false, refusal: "device_revoked" };
    this.seen(found.deviceId);
    return { ok: true, device: { deviceId: found.deviceId, name: found.name } };
  }

  /** Records that the device was active now. */
  seen(deviceId: string): void {
    const now = this.now();
    this.devices = this.devices.map((d) =>
      d.deviceId === deviceId ? { ...d, lastSeenAt: now } : d,
    );
    if (now - (this.lastWritten.get(deviceId) ?? -Infinity) >= LAST_SEEN_WRITE_MS) {
      this.lastWritten.set(deviceId, now);
      this.store.save(this.devices);
    }
  }

  /** The devices that may connect, oldest pairing first. */
  list(): DeviceSummary[] {
    return this.devices
      .filter((d) => d.revokedAt === null)
      .map(({ deviceId, name, pairedAt, lastSeenAt }) => ({
        deviceId,
        name,
        pairedAt,
        lastSeenAt,
      }));
  }

  /** Revokes the device and tells every listener, which closes its sockets. False if there is no
   * such device or it was already revoked. */
  revoke(deviceId: string): boolean {
    const device = this.devices.find((d) => d.deviceId === deviceId && d.revokedAt === null);
    if (device === undefined) return false;
    const now = this.now();
    this.devices = this.devices.map((d) => (d === device ? { ...d, revokedAt: now } : d));
    this.store.save(this.devices);
    for (const listener of this.revokeListeners) listener(deviceId);
    return true;
  }

  onRevoke(listener: (deviceId: string) => void): () => void {
    this.revokeListeners.add(listener);
    return () => this.revokeListeners.delete(listener);
  }
}
