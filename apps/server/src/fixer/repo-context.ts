import { basename } from "node:path";
import type { StackFrame } from "@oncall-hud/protocol";
import type { RepoContext } from "./prompt";
import { isTestFile, type Workspace } from "./workspace";

/** Lines of blame shown on each side of the crashing line. */
const BLAME_CONTEXT_LINES = 6;

/** The innermost frame in app code, or the innermost frame when none is marked in-app. */
export function crashFrame(alert: { stack?: StackFrame[] | undefined }): StackFrame | undefined {
  return alert.stack?.find((frame) => frame.inApp) ?? alert.stack?.[0];
}

/** Maps a frame's file, often an absolute path on the crashing host, to a repo path by longest suffix. */
export function repoPath(file: string, repoFiles: string[]): string | undefined {
  const normalized = file.replace(/\\/g, "/").replace(/^file:\/\//, "");
  let best: string | undefined;
  for (const candidate of repoFiles) {
    if (normalized === candidate || normalized.endsWith(`/${candidate}`)) {
      if (!best || candidate.length > best.length) best = candidate;
    }
  }
  return best;
}

async function coveringTest(ws: Workspace, sourcePath: string, testFiles: string[]) {
  const stem = basename(sourcePath).replace(/\.[^.]+$/, "");
  const byName = testFiles.find((path) => basename(path).startsWith(`${stem}.`));
  if (byName) return byName;
  // A test that imports the file names its path.
  const { matches } = await ws.grep({ pattern: `/${stem}`, literal: true });
  const naming = new Set(matches.map((match) => match.slice(0, match.indexOf(":"))));
  return testFiles.find((path) => naming.has(path));
}

/** Who last changed the lines around `line`, as "sha subject | line: code". */
async function blameAround(ws: Workspace, ref: string, path: string, line: number) {
  const blamed = await ws.blame(ref, path);
  return blamed
    .filter((row) => Math.abs(row.line - line) <= BLAME_CONTEXT_LINES)
    .map((row) => {
      // git marks the oldest fetched commit with ^: it stands for all history before it.
      const sha = `${row.boundary ? "^" : ""}${row.sha.slice(0, 7)}`;
      return `${sha} ${row.summary.slice(0, 60)} | ${row.line}: ${row.content}`;
    })
    .join("\n");
}

/** What the agent is shown of the repository at `ref` before its first turn. */
export async function repoContext(
  ws: Workspace,
  alert: { stack?: StackFrame[] | undefined },
  frame: StackFrame | undefined,
  ref: string,
): Promise<RepoContext & { crashPath: string | undefined }> {
  const files = await ws.listFiles();
  const crashPath = frame ? repoPath(frame.file, files) : undefined;
  const testFiles = files.filter(isTestFile);
  // Each file of the stack trace in app code, with the line of its innermost frame.
  const stackLines = new Map<string, number>();
  for (const stackFrame of alert.stack ?? []) {
    const path = stackFrame.inApp ? repoPath(stackFrame.file, files) : undefined;
    if (path !== undefined && !stackLines.has(path)) stackLines.set(path, stackFrame.line);
  }
  const [gitLog, latestCrashCommitDiff, crashBlame, test] = await Promise.all([
    ws.git(["log", "--format=%h %ad %an %s", "--date=short", "-n", "10", ref]),
    crashPath
      ? ws
          .git(["log", "-1", "--format=%H", ref, "--", crashPath])
          .then((sha) =>
            sha.trim() ? ws.git(["show", "--format=commit %h %s%n%n%b", sha.trim()]) : undefined,
          )
          .catch(() => undefined)
      : undefined,
    crashPath && frame
      ? blameAround(ws, ref, crashPath, frame.line).catch(() => undefined)
      : undefined,
    crashPath ? coveringTest(ws, crashPath, testFiles) : undefined,
  ]);
  const shownPaths = [...[...stackLines.keys()].slice(0, 3), ...(test ? [test] : [])];
  const shownFiles = await Promise.all(
    shownPaths.map(async (path) => ({
      path,
      content: await ws.readFile(path),
      focusLine: stackLines.get(path),
    })),
  );
  return {
    files,
    gitLog,
    latestCrashCommitDiff,
    crashBlame,
    shownFiles,
    testFiles,
    crashPath,
  };
}
