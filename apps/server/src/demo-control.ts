// Pure pieces of the demo control panel (scripts/demo-control.ts): log tails, the tunnel's state
// from its output, and the timeline of one crash from trigger to the incident's phases.

/** The last `max` lines a process printed, joining chunks that split a line. */
export class LogTail {
  private readonly done: string[] = [];
  private partial = "";

  constructor(private readonly max = 200) {}

  push(chunk: string): void {
    const parts = (this.partial + chunk).split(/\r?\n/);
    this.partial = parts.pop() ?? "";
    this.done.push(...parts);
    if (this.done.length > this.max) this.done.splice(0, this.done.length - this.max);
  }

  lines(): string[] {
    const all = this.partial === "" ? [...this.done] : [...this.done, this.partial];
    return all.slice(-this.max);
  }
}

export interface TunnelState {
  url: string | null;
  /** Sentry's integration now posts to this tunnel. */
  webhookSet: boolean;
}

/** Reads the public URL and whether Sentry was pointed at it from `demo:tunnel`'s output. */
export function tunnelState(lines: string[]): TunnelState {
  let url: string | null = null;
  let webhookSet = false;
  for (const line of lines) {
    const opened = /^Tunnel: (https:\/\/\S+) ->/.exec(line);
    if (opened) {
      url = opened[1] ?? null;
      webhookSet = false;
    }
    if (url && line.includes(`now sends to ${url}/webhooks/sentry`)) webhookSet = true;
  }
  return { url, webhookSet };
}

export interface TimelineEntry {
  label: string;
  /** Milliseconds after the trigger. */
  afterMs: number;
}

/** When each phase of the incident a crash opened was first seen, relative to the trigger. */
export class CrashTimeline {
  private triggeredAt: number | null = null;
  private incidentId: string | null = null;
  private seen = new Set<string>();
  private entries: TimelineEntry[] = [];

  trigger(now: number): void {
    this.triggeredAt = now;
    this.incidentId = null;
    this.seen = new Set();
    this.entries = [{ label: "crash triggered", afterMs: 0 }];
  }

  /** Records the incident's phase from one poll; `null` when the server shows no incident. */
  observe(incident: { incidentId: string; phase: string } | null, now: number): void {
    if (this.triggeredAt === null || incident === null) return;
    if (this.incidentId === null) this.incidentId = incident.incidentId;
    if (incident.incidentId !== this.incidentId || this.seen.has(incident.phase)) return;
    this.seen.add(incident.phase);
    this.entries.push({ label: incident.phase, afterMs: now - this.triggeredAt });
  }

  clear(): void {
    this.triggeredAt = null;
    this.incidentId = null;
    this.seen = new Set();
    this.entries = [];
  }

  snapshot(): { triggeredAt: number | null; entries: TimelineEntry[] } {
    return { triggeredAt: this.triggeredAt, entries: [...this.entries] };
  }
}
