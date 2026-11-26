import { parseServerMessage } from "@oncall-hud/protocol";
import type { Snapshot } from "./view";

export const SNAPSHOT_KEY = "oncall-hud.snapshot";
const VERSION = 1;

export interface Saved {
  message: Snapshot;
  savedAt: number;
}

export function encodeSaved(message: Snapshot, savedAt: number): string {
  return JSON.stringify({ v: VERSION, savedAt, message });
}

/** The saved snapshot, or null for an empty key, another version or anything that does not parse
 * as a STANDBY or INCIDENT_UPDATE: a bad value must never stop the plugin from starting. */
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
  if (!parsed.ok || parsed.message.type === "ERROR") return null;
  return { message: parsed.message, savedAt };
}

export interface StorageBridge {
  getLocalStorage(key: string): Promise<string>;
  setLocalStorage(key: string, value: string): Promise<boolean>;
}

/** Reads the saved snapshot, giving up after `timeoutMs` so a host that never answers cannot hold
 * the first frame back. */
export async function readSaved(
  bridge: StorageBridge,
  timeoutMs: number,
  onWarning: (message: string) => void = () => {},
): Promise<Saved | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      onWarning(`getLocalStorage gave no answer in ${timeoutMs} ms`);
      resolve(null);
    }, timeoutMs);
  });
  try {
    const raw = await Promise.race([bridge.getLocalStorage(SNAPSHOT_KEY), timeout]);
    return decodeSaved(raw);
  } catch (error) {
    onWarning(`getLocalStorage threw: ${String(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
