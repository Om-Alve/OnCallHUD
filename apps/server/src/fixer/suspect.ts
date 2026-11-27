import type { CommitRef } from "@oncall-hud/protocol/v2";
import type { Workspace } from "./workspace";

const SUBJECT_MAX_CHARS = 200;

/**
 * Lines of `base`, by path, that the uncommitted change replaces or deletes. A hunk that only
 * adds lines counts the lines on either side of where it adds them.
 */
export async function touchedLines(ws: Workspace, base: string): Promise<Map<string, Set<number>>> {
  const diff = await ws.git(["diff", "-U0", "--no-color", "--no-ext-diff", base]);
  const touched = new Map<string, Set<number>>();
  let lines: Set<number> | undefined;
  for (const row of diff.split("\n")) {
    if (row.startsWith("--- ")) {
      const path = row.startsWith("--- a/") ? row.slice("--- a/".length) : undefined;
      lines = path === undefined ? undefined : (touched.get(path) ?? new Set());
      if (path !== undefined && lines) touched.set(path, lines);
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+/.exec(row);
    if (!hunk || !lines) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count > 0) {
      for (let line = start; line < start + count; line++) lines.add(line);
    } else {
      // Git numbers a pure addition by the line it follows; 0 means the top of the file.
      if (start > 0) lines.add(start);
      lines.add(start + 1);
    }
  }
  return touched;
}

/**
 * Checks the commit the agent named against the repository: it must be on main at `base` and
 * blame must credit it with a line the uncommitted fix changes. Returns the commit, or why not.
 */
export async function checkSuspect(
  ws: Workspace,
  base: string,
  named: string,
): Promise<CommitRef | { dropped: string }> {
  if (!/^[0-9a-f]{7,40}$/i.test(named)) return { dropped: `"${named}" is not a commit sha` };
  const found = await ws.tryGit(["rev-parse", "--verify", "--quiet", `${named}^{commit}`]);
  const sha = found.output.trim();
  if (found.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) {
    return { dropped: `${named} is not in the fetched history` };
  }
  if (!(await ws.isAncestor(sha, base))) return { dropped: `${named} is not on main` };
  for (const [path, lines] of await touchedLines(ws, base)) {
    const blamed = await ws.blame(base, path).catch(() => []);
    if (blamed.some((row) => lines.has(row.line) && row.sha === sha && !row.boundary)) {
      const subject = (await ws.git(["log", "-1", "--format=%s", sha])).trim();
      return { sha, subject: subject.slice(0, SUBJECT_MAX_CHARS) };
    }
  }
  return { dropped: `${named} did not write any line the fix changes` };
}
