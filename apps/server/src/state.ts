import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const FIRST_INCIDENT_NUMBER = 204;

/** oncall-hud/.data/state.json, git-ignored. */
export const DEFAULT_STATE_FILE = fileURLToPath(
  new URL("../../../.data/state.json", import.meta.url),
);

const ServerStateSchema = z.strictObject({
  nextIncidentNumber: z.number().int().positive(),
});
export type ServerState = z.infer<typeof ServerStateSchema>;

function parseState(text: string): ServerState | undefined {
  try {
    const result = ServerStateSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

/** What the server keeps across restarts. */
export interface StateStore {
  load(): ServerState;
  save(state: ServerState): void;
}

export class MemoryStateStore implements StateStore {
  constructor(private state: ServerState = { nextIncidentNumber: FIRST_INCIDENT_NUMBER }) {}

  load(): ServerState {
    return this.state;
  }

  save(state: ServerState): void {
    this.state = state;
  }
}

/** A JSON file read once at startup and replaced atomically (write, then rename) on every save. */
export class FileStateStore implements StateStore {
  private state: ServerState;

  constructor(
    private readonly path: string,
    private readonly log: (message: string, error?: unknown) => void,
  ) {
    this.state = this.read();
  }

  load(): ServerState {
    return this.state;
  }

  save(state: ServerState): void {
    this.state = state;
    const temporary = `${this.path}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(temporary, `${JSON.stringify(state)}\n`);
      renameSync(temporary, this.path);
    } catch (error) {
      // Losing the counter only risks a repeated number, which must not stop an incident.
      this.log(`state: could not write ${this.path}`, error);
    }
  }

  private read(): ServerState {
    const fresh = { nextIncidentNumber: FIRST_INCIDENT_NUMBER };
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch {
      this.log(
        `state: no state file at ${this.path}; incidents start at INC-${FIRST_INCIDENT_NUMBER}`,
      );
      return fresh;
    }
    const state = parseState(text);
    if (!state) {
      this.log(
        `state: ${this.path} is not valid state; incidents start at INC-${FIRST_INCIDENT_NUMBER}`,
      );
      return fresh;
    }
    this.log(`state: next incident is INC-${state.nextIncidentNumber} (${this.path})`);
    return state;
  }
}
