import { type BoardMessage, parseServerMessage } from "@oncall-hud/protocol/v2";

export const SNAPSHOT_KEY = "oncall-hud.snapshot";
// Version 1 held a single-incident snapshot; it is not read back.
const VERSION = 2;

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
  if (raw === null || raw === undefined || raw === "") return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null) return null;
  const { v, savedAt, message } = json as { v?: unknown; savedAt?: unknown; message?: unknown };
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

/**
 * Reads the saved board from the bridge and from the WebView's localStorage and returns the
 * newer one. The simulator keeps bridge storage only for the life of its process, while the
 * WebView's localStorage survives a relaunch; hardware may differ, so both are written and read.
 * The bridge read gives up after `timeoutMs`, so a host that never answers cannot hold the first
 * frame back.
 */
export async function readSaved(
  bridge: StorageBridge,
  web: WebStorage | null,
  timeoutMs: number,
  onWarning: (message: string) => void = () => {},
): Promise<(Saved & { source: SavedSource }) | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      onWarning(`getLocalStorage gave no answer in ${timeoutMs} ms`);
      resolve(null);
    }, timeoutMs);
  });
  let fromBridge: Saved | null = null;
  try {
    fromBridge = decodeSaved(await Promise.race([bridge.getLocalStorage(SNAPSHOT_KEY), timeout]));
  } catch (error) {
    onWarning(`getLocalStorage threw: ${String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  let fromWeb: Saved | null = null;
  try {
    fromWeb = decodeSaved(web?.getItem(SNAPSHOT_KEY));
  } catch (error) {
    onWarning(`localStorage.getItem threw: ${String(error)}`);
  }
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
  const value = encodeSaved(message, savedAt);
  try {
    web?.setItem(SNAPSHOT_KEY, value);
  } catch (error) {
    onWarning(`localStorage.setItem threw: ${String(error)}`);
  }
  bridge.setLocalStorage(SNAPSHOT_KEY, value).then(
    (ok) => {
      if (!ok) onWarning("setLocalStorage refused the board");
    },
    (error) => onWarning(`setLocalStorage threw: ${String(error)}`),
  );
}
