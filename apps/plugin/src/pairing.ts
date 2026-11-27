import {
  type AuthRefusal,
  type DeviceIdentity,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
  PairClaimAnswerSchema,
  PairStartAnswerSchema,
} from "@oncall-hud/protocol";

/** How long to wait before asking again after the server could not be reached. */
const UNREACHABLE_RETRY_MS = 5000;

/** What the pairing screen shows. Times are this device's clock. */
export type PairView =
  | { kind: "asking" }
  | { kind: "code"; code: string; expiresAt: number }
  | { kind: "expired" }
  | { kind: "unreachable"; retryAt: number }
  | { kind: "limited"; retryAt: number }
  | { kind: "approved"; name: string };

export interface Paired {
  token: string;
  device: DeviceIdentity;
}

export interface PairingOptions {
  httpBase: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
  show: (view: PairView) => void;
  onWarning?: (message: string) => void;
}

/**
 * A device without a token: asks the server for a code, shows it, and polls until the owner
 * approves it, then resolves with the token. A code that expires stays on screen as expired until
 * a tap asks for a new one, so glasses left alone do not keep asking.
 */
export class Pairing {
  private view: PairView = { kind: "asking" };
  private timer: unknown = null;
  /** Bumped by every new request, so an answer to an older one is dropped. */
  private generation = 0;
  private done: ((paired: Paired) => void) | null = null;

  constructor(private readonly options: PairingOptions) {}

  run(): Promise<Paired> {
    return new Promise((resolve) => {
      this.done = resolve;
      void this.ask();
    });
  }

  /** Ends the pairing without a token: no request or timer of it does anything afterwards. */
  stop(): void {
    this.generation += 1;
    this.clearTimer();
    this.done = null;
  }

  /** A tap: a new code when the last one is gone or the server was not reached. */
  tap(): void {
    if (this.view.kind === "expired" || this.view.kind === "unreachable") void this.ask();
  }

  private set(view: PairView): void {
    this.view = view;
    this.options.show(view);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.options.cancel(this.timer);
    this.timer = null;
  }

  private later(ms: number, fn: () => void): void {
    this.clearTimer();
    this.timer = this.options.schedule(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  private async post(path: string, body?: unknown): Promise<Response | null> {
    try {
      return await this.options.fetch(`${this.options.httpBase}${path}`, {
        method: "POST",
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
    } catch (error) {
      this.options.onWarning?.(`${path} failed: ${String(error)}`);
      return null;
    }
  }

  private async ask(): Promise<void> {
    const generation = ++this.generation;
    this.clearTimer();
    this.set({ kind: "asking" });
    const response = await this.post(PAIR_START_PATH);
    if (generation !== this.generation) return;
    if (response === null) {
      this.set({ kind: "unreachable", retryAt: this.options.now() + UNREACHABLE_RETRY_MS });
      this.later(UNREACHABLE_RETRY_MS, () => void this.ask());
      return;
    }
    const json: unknown = await response.json().catch(() => null);
    if (generation !== this.generation) return;
    if (response.status === 429) {
      const wait = Math.max(
        UNREACHABLE_RETRY_MS,
        Number((json as { retryInMs?: unknown } | null)?.retryInMs) || 0,
      );
      this.set({ kind: "limited", retryAt: this.options.now() + wait });
      this.later(wait, () => void this.ask());
      return;
    }
    const started = PairStartAnswerSchema.safeParse(json);
    if (!started.success) {
      this.options.onWarning?.(`${PAIR_START_PATH} answered ${response.status}`);
      this.set({ kind: "unreachable", retryAt: this.options.now() + UNREACHABLE_RETRY_MS });
      this.later(UNREACHABLE_RETRY_MS, () => void this.ask());
      return;
    }
    const { pairingId, code, expiresInMs, pollMs } = started.data;
    this.set({ kind: "code", code, expiresAt: this.options.now() + expiresInMs });
    const poll = async (): Promise<void> => {
      const answer = await this.post(PAIR_CLAIM_PATH, { pairingId });
      if (generation !== this.generation) return;
      const claimed = PairClaimAnswerSchema.safeParse(await answer?.json().catch(() => null));
      if (generation !== this.generation) return;
      if (!claimed.success || claimed.data.status === "pending") {
        // A lost poll keeps the code: the owner may be typing it.
        this.later(pollMs, () => void poll());
        return;
      }
      if (claimed.data.status === "expired") {
        this.set({ kind: "expired" });
        return;
      }
      const { token, device } = claimed.data;
      this.set({ kind: "approved", name: device.name });
      this.done?.({ token, device });
      this.done = null;
    };
    this.later(pollMs, () => void poll());
  }
}

/** The line that says why the glasses are pairing again. */
export function refusalLine(refusal: AuthRefusal): string {
  switch (refusal) {
    case "device_revoked":
      return "The owner revoked these glasses. Pair them again.";
    case "unknown_device":
      return "The server does not know these glasses. Pair them again.";
    case "missing_token":
      return "The server asked for a device token. Pair these glasses again.";
  }
}
