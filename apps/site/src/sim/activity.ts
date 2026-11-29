import type { ActivityEvent, ActivitySource } from "./contract";

/** How many events the feed keeps; older ones fall off the top. */
export const ACTIVITY_LIMIT = 200;

export interface ActivityExtra {
  incidentId?: string | undefined;
  detail?: string | undefined;
  code?: boolean | undefined;
}

/** The story of what happened off the lens, oldest first. Each add makes a new array. */
export class ActivityLog {
  private nextId = 1;
  events: readonly ActivityEvent[] = [];

  constructor(private readonly changed: () => void) {}

  add(source: ActivitySource, title: string, extra: ActivityExtra = {}): void {
    const event: ActivityEvent = { id: this.nextId, at: Date.now(), source, title };
    this.nextId += 1;
    if (extra.incidentId !== undefined) event.incidentId = extra.incidentId;
    if (extra.detail !== undefined && extra.detail !== "") event.detail = extra.detail;
    if (extra.code === true) event.code = true;
    this.events = [...this.events, event].slice(-ACTIVITY_LIMIT);
    this.changed();
  }
}
