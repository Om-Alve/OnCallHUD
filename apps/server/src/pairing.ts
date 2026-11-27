import { createHash, randomBytes, randomInt } from "node:crypto";
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  type PairClaimAnswer,
  type PairStartAnswer,
} from "@oncall-hud/protocol";
import type { DeviceRegistry } from "./devices";

export const PAIRING_TTL_MS = 10 * 60_000;
export const PAIRING_POLL_MS = 1500;
/** Pairings waiting at once, from anyone: an attacker cannot fill the code space. */
export const MAX_PENDING_PAIRINGS = 8;
/** Pairing starts per client address per minute. */
export const STARTS_PER_MINUTE = 5;

interface Pending {
  code: string;
  expiresAt: number;
  approved: { name: string } | null;
}

export type StartResult = { ok: true; answer: PairStartAnswer } | { ok: false; retryInMs: number };

export type ApproveResult = { ok: true; name: string } | { ok: false; error: string };

/** Counts events per key in a fixed window. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  /** The wait while the key is at its limit, else undefined. Counts nothing. */
  over(key: string): number | undefined {
    const window = this.windows.get(key);
    if (window === undefined) return undefined;
    const left = window.start + this.windowMs - this.now();
    return left > 0 && window.count >= this.limit ? left : undefined;
  }

  /** Counts one event; false, with the wait, when the key is over its limit. */
  take(key: string): { ok: true } | { ok: false; retryInMs: number } {
    const now = this.now();
    let window = this.windows.get(key);
    if (window === undefined || now - window.start >= this.windowMs) {
      window = { start: now, count: 0 };
      this.windows.set(key, window);
    }
    if (window.count >= this.limit) {
      return { ok: false, retryInMs: window.start + this.windowMs - now };
    }
    window.count += 1;
    return { ok: true };
  }
}

const idHash = (pairingId: string) => createHash("sha256").update(pairingId).digest("hex");

function newCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Pairings in progress. A code is short-lived, single-use, unique among those waiting, and worth
 * nothing until the owner approves it; even then only the holder of its pairing id collects the
 * token. Nothing here survives a restart: a device pairing across one simply asks for a new code.
 */
export class PairingDesk {
  /** By the hash of the pairing id. */
  private readonly pending = new Map<string, Pending>();
  private readonly starts: RateLimiter;

  constructor(
    private readonly devices: DeviceRegistry,
    private readonly now: () => number,
  ) {
    this.starts = new RateLimiter(STARTS_PER_MINUTE, 60_000, now);
  }

  start(client: string): StartResult {
    this.sweep();
    const limited = this.starts.take(client);
    if (!limited.ok) return limited;
    if (this.pending.size >= MAX_PENDING_PAIRINGS) {
      const soonest = Math.min(...[...this.pending.values()].map((p) => p.expiresAt));
      return { ok: false, retryInMs: soonest - this.now() };
    }
    const waiting = new Set([...this.pending.values()].map((p) => p.code));
    let code = newCode();
    while (waiting.has(code)) code = newCode();
    const pairingId = randomBytes(32).toString("base64url");
    this.pending.set(idHash(pairingId), {
      code,
      expiresAt: this.now() + PAIRING_TTL_MS,
      approved: null,
    });
    return {
      ok: true,
      answer: { pairingId, code, expiresInMs: PAIRING_TTL_MS, pollMs: PAIRING_POLL_MS },
    };
  }

  /** The owner's approval of a code; `code` is already normalized. */
  approve(code: string, name: string): ApproveResult {
    this.sweep();
    const pairing = [...this.pending.values()].find((p) => p.code === code);
    if (pairing === undefined) {
      return { ok: false, error: "No pairing is waiting with that code; it may have expired." };
    }
    if (pairing.approved !== null) {
      return { ok: false, error: `That code is already approved as ${pairing.approved.name}.` };
    }
    pairing.approved = { name };
    return { ok: true, name };
  }

  /** The device's poll. An approved pairing becomes a device here, once. */
  claim(pairingId: string): PairClaimAnswer {
    this.sweep();
    const key = idHash(pairingId);
    const pairing = this.pending.get(key);
    if (pairing === undefined) return { status: "expired" };
    if (pairing.approved === null) {
      return { status: "pending", expiresInMs: pairing.expiresAt - this.now() };
    }
    this.pending.delete(key);
    const { token, device } = this.devices.pair(pairing.approved.name);
    return { status: "approved", token, device };
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, pairing] of this.pending) {
      if (pairing.expiresAt <= now) this.pending.delete(key);
    }
  }
}
