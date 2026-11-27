import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyState, FileStateStore } from "./state";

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
    expect(store.load()).toEqual(emptyState());
    store.save({ ...emptyState(), nextIncidentNumber: 205 });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 3,
      nextIncidentNumber: 205,
      incidents: [],
      alerts: [],
      recent: [],
      notes: [],
      closedIssues: [],
      branches: [],
      owed: [],
    });
    const restarted = new FileStateStore(path, (message) => logged.push(message));
    expect(restarted.load().nextIncidentNumber).toBe(205);
    expect(logged).toEqual([
      `state: no state file at ${path}; incidents start at INC-204`,
      `state: next incident is INC-205, 0 open (${path})`,
    ]);
  });

  it("keeps the counter of a version 1 file", () => {
    const path = tempFile();
    new FileStateStore(path, () => {}).save(emptyState());
    writeFileSync(path, '{"nextIncidentNumber":231}');
    expect(new FileStateStore(path, () => {}).load()).toEqual({
      ...emptyState(),
      nextIncidentNumber: 231,
    });
  });

  it.each(["not json", '{"nextIncidentNumber":"x"}', '{"nextIncidentNumber":5,"extra":1}'])(
    "starts at 204 and says so when the file holds %s",
    (content) => {
      const path = tempFile();
      new FileStateStore(path, () => {}).save({ ...emptyState(), nextIncidentNumber: 300 });
      writeFileSync(path, content);
      const logged: string[] = [];
      expect(new FileStateStore(path, (message) => logged.push(message)).load()).toEqual(
        emptyState(),
      );
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatch(
        new RegExp(`^state: ${path} is not valid state; incidents start at INC-204`),
      );
    },
  );
});
