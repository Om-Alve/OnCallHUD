// apps/server/src/state.ts for the browser bundle, in place of the real module wherever
// apps/server/src/fakes.ts imports it (see vite.config.ts). The real module names its default
// state file with new URL("../../../.data/state.json", import.meta.url), which a build would copy
// into the site's assets from the author's disk. The simulation keeps its state in memory, so this
// has the in-memory store and the empty state, and no file writes. demo.test.ts checks that it
// matches the real module.
import type { PersistedState } from "@oncall-hud/protocol";
import type { StateStore } from "../../../../server/src/state";

export function emptyState(): PersistedState {
  return {
    version: 3,
    nextIncidentNumber: 204,
    incidents: [],
    alerts: [],
    recent: [],
    notes: [],
    closedIssues: [],
    branches: [],
    owed: [],
  };
}

export class MemoryStateStore implements StateStore {
  constructor(private state: PersistedState = emptyState()) {}

  load(): PersistedState {
    return this.state;
  }

  save(state: PersistedState): void {
    this.state = state;
  }
}

/** The fake repository saves through this only when it has a file, which it has not here. */
export function writeJsonAtomic(path: string): never {
  throw new Error(`No file system in the browser: cannot write ${path}`);
}
