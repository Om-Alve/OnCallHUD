import { type ClientMessage, parseServerMessage } from "@oncall-hud/protocol";
import type { SocketEvent } from "./state";

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_CAP_MS = 15000;
const JITTER = 0.2;

export class Backoff {
  private attempt = 0;

  constructor(private readonly random: (() => number) | null = Math.random) {}

  next(): number {
    const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.attempt);
    this.attempt += 1;
    if (this.random === null) return base;
    const spread = 1 + JITTER * (2 * this.random() - 1);
    return Math.min(BACKOFF_CAP_MS, Math.round(base * spread));
  }

  reset(): void {
    this.attempt = 0;
  }
}

export interface SocketHandlers {
  open(): void;
  /** `code` is the WebSocket close code; a refused upgrade gives 1006, like a lost network. */
  close(code?: number): void;
  message(data: unknown): void;
}

export interface SocketLike {
  isOpen(): boolean;
  send(data: string): void;
  close(): void;
}

function browserSocket(url: string, handlers: SocketHandlers, protocols: string[]): SocketLike {
  const ws = new WebSocket(url, protocols);
  ws.onopen = () => handlers.open();
  ws.onclose = (event) => handlers.close(event.code);
  ws.onmessage = (event) => handlers.message(event.data);
  return {
    isOpen: () => ws.readyState === WebSocket.OPEN,
    send: (data) => ws.send(data),
    close: () => ws.close(),
  };
}

export interface HudSocketOptions {
  url: string;
  /** WebSocket subprotocols to offer; the HUD token travels as one (packages/protocol). */
  protocols?: string[];
  onEvent: (event: SocketEvent) => void;
  onWarning?: (message: string) => void;
  /** Told of every close this client did not ask for, after the reconnect is scheduled; calling
   * close() from here stops it. */
  onClose?: (code: number | undefined) => void;
  createSocket?: (url: string, handlers: SocketHandlers, protocols: string[]) => SocketLike;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  backoff?: Backoff;
}

export class HudSocket {
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private stopped = false;
  private readonly backoff: Backoff;
  private readonly createSocket: (
    url: string,
    handlers: SocketHandlers,
    protocols: string[],
  ) => SocketLike;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;

  constructor(private readonly options: HudSocketOptions) {
    this.backoff = options.backoff ?? new Backoff();
    this.createSocket = options.createSocket ?? browserSocket;
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel =
      options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  send(message: ClientMessage): boolean {
    if (this.socket === null || !this.socket.isOpen()) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  close(): void {
    this.stopped = true;
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private connect(): void {
    this.timer = null;
    const socket: SocketLike = this.createSocket(
      this.options.url,
      {
        open: () => {
          this.backoff.reset();
          this.options.onEvent({ type: "socket_opened" });
        },
        message: (data) => this.receive(data),
        close: (code) => {
          // A socket this client already let go of (close(), or replaced) reports nothing.
          if (this.socket !== socket) return;
          this.socket = null;
          this.options.onEvent({ type: "socket_closed" });
          if (!this.stopped) this.timer = this.schedule(() => this.connect(), this.backoff.next());
          this.options.onClose?.(code);
        },
      },
      this.options.protocols ?? [],
    );
    this.socket = socket;
  }

  private receive(data: unknown): void {
    let json: unknown;
    try {
      json = JSON.parse(String(data));
    } catch {
      this.options.onWarning?.("dropped a frame that is not JSON");
      return;
    }
    const parsed = parseServerMessage(json);
    if (!parsed.ok) {
      this.options.onWarning?.(`dropped a frame that is not a ServerMessage: ${parsed.error}`);
      return;
    }
    this.options.onEvent({ type: "socket_message", message: parsed.message });
  }
}
