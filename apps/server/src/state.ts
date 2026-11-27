import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type PersistedState, parsePersistedState } from "@oncall-hud/protocol";

export const FIRST_INCIDENT_NUMBER = 204;

/** oncall-hud/.data/state.json, git-ignored. */
export const DEFAULT_STATE_FILE = fileURLToPath(
  new URL("../../../.data/state.json", import.meta.url),
);

/**
 * Where the fake repository keeps its branches and PRs in fake mode: beside the state file, so a
 * restart finds GitHub as the server left it, as it would with the real one.
 */
export function fakeRepositoryFile(stateFile: string): string {
  return join(dirname(stateFile), `${basename(stateFile, extname(stateFile))}.fake-github.json`);
}

/** Writes `value` as one JSON line to a temporary file, then renames it over `path`. */
export function writeJsonAtomic(path: string, value: unknown, mode?: number): void {
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, mode === undefined ? {} : { mode });
  renameSync(temporary, path);
}

export function emptyState(): PersistedState {
  return {
    version: 3,
    nextIncidentNumber: FIRST_INCIDENT_NUMBER,
    incidents: [],
    alerts: [],
    recent: [],
    notes: [],
    closedIssues: [],
    branches: [],
    owed: [],
  };
}

/**
 * What the server keeps across restarts: the counter, the open incidents with their alerts and
 * notes, the recent closed incidents, the closed incidents' issues, the branches the workshop
 * pushed, and the effects a close still owes.
 */
export interface StateStore {
  load(): PersistedState;
  save(state: PersistedState): void;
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

/** A JSON file read once at startup and replaced atomically (write, then rename) on every save. */
export class FileStateStore implements StateStore {
  private state: PersistedState;

  constructor(
    private readonly path: string,
    private readonly log: (message: string, error?: unknown) => void,
  ) {
    this.state = this.read();
  }

  load(): PersistedState {
    return this.state;
  }

  save(state: PersistedState): void {
    this.state = state;
    try {
      writeJsonAtomic(this.path, state);
    } catch (error) {
      // A lost write risks a repeated number or a forgotten incident, which must not stop one.
      this.log(`state: could not write ${this.path}`, error);
    }
  }

  private read(): PersistedState {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch {
      this.log(
        `state: no state file at ${this.path}; incidents start at INC-${FIRST_INCIDENT_NUMBER}`,
      );
      return emptyState();
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const parsed = parsePersistedState(json);
    if (!parsed.ok) {
      this.log(
        `state: ${this.path} is not valid state; incidents start at INC-${FIRST_INCIDENT_NUMBER}\n${parsed.error}`,
      );
      return emptyState();
    }
    const { nextIncidentNumber, incidents } = parsed.state;
    this.log(
      `state: next incident is INC-${nextIncidentNumber}, ${incidents.length} open (${this.path})`,
    );
    return parsed.state;
  }
}
