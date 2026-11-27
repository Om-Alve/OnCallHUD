// Pure pieces of the demo control panel (scripts/demo-control.ts): the tunnel's state from its
// output, and the timeline of one crash from trigger to the incident's phases.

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

/** What the timeline reads from the server's BOARD: open incidents and the recently closed. */
export interface BoardPhases {
  incidents: { incidentId: string; stage: { phase: string } }[];
  recent: { incidentId: string; stage: { phase: string } }[];
}

function phaseOn(board: BoardPhases, incidentId: string): string | undefined {
  return [...board.incidents, ...board.recent].find((entry) => entry.incidentId === incidentId)
    ?.stage.phase;
}

/**
 * When each phase of the incident a crash opened was first seen, relative to the trigger. That
 * incident is the first one on a board that was not on the board at the trigger.
 */
export class CrashTimeline {
  private triggeredAt: number | null = null;
  private known = new Set<string>();
  private incidentId: string | null = null;
  private seen = new Set<string>();
  private entries: TimelineEntry[] = [];

  /** `board` is the last one polled before the trigger, whose incidents the crash did not open. */
  trigger(now: number, board: BoardPhases | null): void {
    this.triggeredAt = now;
    this.known = new Set(
      board ? [...board.incidents, ...board.recent].map((entry) => entry.incidentId) : [],
    );
    this.incidentId = null;
    this.seen = new Set();
    this.entries = [{ label: "crash triggered", afterMs: 0 }];
  }

  /** Records the phase of the crash's incident from one poll; `null` when the server is down. */
  observe(board: BoardPhases | null, now: number): void {
    if (this.triggeredAt === null || board === null) return;
    this.incidentId ??=
      board.incidents.find((incident) => !this.known.has(incident.incidentId))?.incidentId ?? null;
    if (this.incidentId === null) return;
    const phase = phaseOn(board, this.incidentId);
    if (phase === undefined || this.seen.has(phase)) return;
    this.seen.add(phase);
    this.entries.push({ label: phase, afterMs: now - this.triggeredAt });
  }

  clear(): void {
    this.triggeredAt = null;
    this.known = new Set();
    this.incidentId = null;
    this.seen = new Set();
    this.entries = [];
  }

  snapshot(): { triggeredAt: number | null; entries: TimelineEntry[] } {
    return { triggeredAt: this.triggeredAt, entries: [...this.entries] };
  }
}
