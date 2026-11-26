import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileStateStore } from "./state";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "oncall-state-"));
  dirs.push(dir);
  return join(dir, "nested", "state.json");
}

describe("FileStateStore", () => {
  it("starts at 204 without a file, writes the file and reads it back on the next start", () => {
    const path = tempFile();
    const logged: string[] = [];
    const store = new FileStateStore(path, (message) => logged.push(message));
    expect(store.load()).toEqual({ nextIncidentNumber: 204 });
    store.save({ nextIncidentNumber: 205 });
    expect(readFileSync(path, "utf8")).toBe('{"nextIncidentNumber":205}\n');
    const restarted = new FileStateStore(path, (message) => logged.push(message));
    expect(restarted.load()).toEqual({ nextIncidentNumber: 205 });
    expect(logged).toEqual([
      `state: no state file at ${path}; incidents start at INC-204`,
      `state: next incident is INC-205 (${path})`,
    ]);
  });

  it.each(["not json", '{"nextIncidentNumber":"x"}', '{"nextIncidentNumber":5,"extra":1}'])(
    "starts at 204 and says so when the file holds %s",
    (content) => {
      const path = tempFile();
      new FileStateStore(path, () => {}).save({ nextIncidentNumber: 300 });
      writeFileSync(path, content);
      const logged: string[] = [];
      expect(new FileStateStore(path, (message) => logged.push(message)).load()).toEqual({
        nextIncidentNumber: 204,
      });
      expect(logged).toEqual([`state: ${path} is not valid state; incidents start at INC-204`]);
    },
  );
});
