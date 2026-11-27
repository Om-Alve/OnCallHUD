import {
  type BoardMessage,
  type DeviceIdentity,
  DeviceIdentitySchema,
  parseServerMessage,
  SECRET_PATTERN,
} from "@oncall-hud/protocol";
import { parseServerAddress } from "./config";

export const SNAPSHOT_KEY = "oncall-hud.snapshot";
// Version 1 held a single-incident snapshot; it is not read back.
const VERSION = 2;

/** A stored value as a JSON object, or null when it is empty or anything else. */
function parseObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof json === "object" && json !== null ? (json as Record<string, unknown>) : null;
}

export interface Saved {
  message: BoardMessage;
  savedAt: number;
}

export function encodeSaved(message: BoardMessage, savedAt: number): string {
  return JSON.stringify({ v: VERSION, savedAt, message });
}

/** The saved board, or null for an empty key, another version or anything that does not parse
 * as a BOARD: a bad value must never stop the plugin from starting. */
export function decodeSaved(raw: string | null | undefined): Saved | null {
  const json = parseObject(raw);
  if (json === null) return null;
  const { v, savedAt, message } = json;
  if (v !== VERSION || typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
  const parsed = parseServerMessage(message);
  if (!parsed.ok || parsed.message.type !== "BOARD") return null;
  return { message: parsed.message, savedAt };
}

export interface StorageBridge {
  getLocalStorage(key: string): Promise<string>;
  setLocalStorage(key: string, value: string): Promise<boolean>;
}

/** The WebView's own storage, where the page has one. */
export type WebStorage = Pick<Storage, "getItem" | "setItem">;

export type SavedSource = "bridge" | "webview";

/** The raw value of `key` in the bridge and in the WebView, either null when absent or failing. The
 * bridge read gives up after `timeoutMs`, so a host that never answers cannot hold startup back. */
async function readBoth(
  bridge: StorageBridge,
  web: WebStorage | null,
  key: string,
  timeoutMs: number,
  onWarning: (message: string) => void,
): Promise<{ bridge: string | null; web: string | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      onWarning(`getLocalStorage gave no answer in ${timeoutMs} ms`);
      resolve(null);
    }, timeoutMs);
  });
  let fromBridge: string | null = null;
  try {
    fromBridge = await Promise.race([bridge.getLocalStorage(key), timeout]);
  } catch (error) {
    onWarning(`getLocalStorage threw: ${String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  let fromWeb: string | null = null;
  try {
    fromWeb = web?.getItem(key) ?? null;
  } catch (error) {
    onWarning(`localStorage.getItem threw: ${String(error)}`);
  }
  return { bridge: fromBridge, web: fromWeb };
}

/** Writes `value` under `key` to both stores; a store that fails is reported and the other still
 * holds it. */
function writeBoth(
  bridge: StorageBridge,
  web: WebStorage | null,
  key: string,
  value: string,
  onWarning: (message: string) => void,
): void {
  try {
    web?.setItem(key, value);
  } catch (error) {
    onWarning(`localStorage.setItem threw: ${String(error)}`);
  }
  bridge.setLocalStorage(key, value).then(
    (ok) => {
      if (!ok) onWarning(`setLocalStorage refused ${key}`);
    },
    (error) => onWarning(`setLocalStorage threw: ${String(error)}`),
  );
}

/**
 * Reads the saved board from the bridge and from the WebView's localStorage and returns the
 * newer one. The simulator keeps bridge storage only for the life of its process, while the
 * WebView's localStorage survives a relaunch; hardware may differ, so both are written and read.
 */
export async function readSaved(
  bridge: StorageBridge,
  web: WebStorage | null,
  timeoutMs: number,
  onWarning: (message: string) => void = () => {},
): Promise<(Saved & { source: SavedSource }) | null> {
  const raw = await readBoth(bridge, web, SNAPSHOT_KEY, timeoutMs, onWarning);
  const fromBridge = decodeSaved(raw.bridge);
  const fromWeb = decodeSaved(raw.web);
  if (fromWeb !== null && (fromBridge === null || fromWeb.savedAt > fromBridge.savedAt)) {
    return { ...fromWeb, source: "webview" };
  }
  return fromBridge === null ? null : { ...fromBridge, source: "bridge" };
}

/** Writes the board to both stores; a store that fails is reported and the other still holds it. */
export function writeSaved(
  bridge: StorageBridge,
  web: WebStorage | null,
  message: BoardMessage,
  savedAt: number,
  onWarning: (message: string) => void = () => {},
): void {
  writeBoth(bridge, web, SNAPSHOT_KEY, encodeSaved(message, savedAt), onWarning);
}

// --- The device token ------------------------------------------------------------------------

export const DEVICE_KEY = "oncall-hud.device";

/** The token this device was paired with, and the server that issued it. */
export interface StoredDevice {
  /** The server's origin; a token from another server is not offered to this one. */
  server: string;
  token: string;
  device: DeviceIdentity;
}

export function encodeDevice(stored: StoredDevice): string {
  return JSON.stringify({ v: 1, ...stored });
}

/** The stored device for `server`, or null for an empty key, another server or a bad value. */
export function decodeDevice(raw: string | null | undefined, server: string): StoredDevice | null {
  const json = parseObject(raw);
  if (json === null) return null;
  const { v, server: stored, token, device } = json;
  if (v !== 1 || stored !== server || typeof token !== "string" || !SECRET_PATTERN.test(token)) {
    return null;
  }
  const parsed = DeviceIdentitySchema.safeParse(device);
  return parsed.success ? { server, token, device: parsed.data } : null;
}

/** The token from either store: the WebView's survives a relaunch on the simulator, the bridge's
 * may be the one that survives on a phone. */
export async function readDevice(
  bridge: StorageBridge,
  web: WebStorage | null,
  server: string,
  timeoutMs: number,
  onWarning: (message: string) => void = () => {},
): Promise<StoredDevice | null> {
  const raw = await readBoth(bridge, web, DEVICE_KEY, timeoutMs, onWarning);
  return decodeDevice(raw.web, server) ?? decodeDevice(raw.bridge, server);
}

export function writeDevice(
  bridge: StorageBridge,
  web: WebStorage | null,
  stored: StoredDevice,
  onWarning: (message: string) => void = () => {},
): void {
  writeBoth(bridge, web, DEVICE_KEY, encodeDevice(stored), onWarning);
}

/** Forgets the token and the board it was allowed to see, after the server refused the token. */
export function forgetDevice(
  bridge: StorageBridge,
  web: WebStorage | null,
  onWarning: (message: string) => void = () => {},
): void {
  writeBoth(bridge, web, DEVICE_KEY, "", onWarning);
  writeBoth(bridge, web, SNAPSHOT_KEY, "", onWarning);
}

// --- The server the wearer chose ---------------------------------------------------------------

export const SERVER_KEY = "oncall-hud.server";

export function encodeServer(origin: string): string {
  return JSON.stringify({ v: 1, server: origin });
}

/** The saved server origin, or null for an empty key or anything that is not one. */
export function decodeServer(raw: string | null | undefined): string | null {
  const json = parseObject(raw);
  if (json === null || json.v !== 1 || typeof json.server !== "string") return null;
  const address = parseServerAddress(json.server);
  return address.ok && address.origin === json.server ? address.origin : null;
}

/** The server entered on the phone in an earlier launch, from either store. */
export async function readServer(
  bridge: StorageBridge,
  web: WebStorage | null,
  timeoutMs: number,
  onWarning: (message: string) => void = () => {},
): Promise<string | null> {
  const raw = await readBoth(bridge, web, SERVER_KEY, timeoutMs, onWarning);
  return decodeServer(raw.web) ?? decodeServer(raw.bridge);
}

export function writeServer(
  bridge: StorageBridge,
  web: WebStorage | null,
  origin: string,
  onWarning: (message: string) => void = () => {},
): void {
  writeBoth(bridge, web, SERVER_KEY, encodeServer(origin), onWarning);
}

/** Forgets the server, and with it the token it issued and the board it sent. */
export function forgetServer(
  bridge: StorageBridge,
  web: WebStorage | null,
  onWarning: (message: string) => void = () => {},
): void {
  writeBoth(bridge, web, SERVER_KEY, "", onWarning);
  forgetDevice(bridge, web, onWarning);
}
