import {
  type ChangedFile,
  PR_DETAIL_LINE_MAX_CHARS,
  PR_DETAIL_MAX_LINES,
  type PullRequestDetail,
} from "@oncall-hud/protocol";

function clip(line: string): string {
  const flat = line.replace(/\t/g, "  ").replace(/(.)\s+$/, "$1");
  return flat.length <= PR_DETAIL_LINE_MAX_CHARS
    ? flat
    : `${flat.slice(0, PR_DETAIL_LINE_MAX_CHARS - 1)}…`;
}

/**
 * Turns `git diff` output into what the lens can scroll: per file a "path +a -d" heading, then
 * each hunk as "@@ line N" and its "+", "-" and " " lines. Git's own headers are dropped; a code line always keeps its one-character marker.
 */
export function pullRequestDetail(title: string, diff: string): PullRequestDetail {
  const files: ChangedFile[] = [];
  const lines: string[] = [];
  let file: ChangedFile | undefined;
  let headingAt = -1;
  let inHunk = false;
  for (const raw of diff.split("\n")) {
    const start = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
    if (start) {
      file = { path: start[2] ?? "", additions: 0, deletions: 0 };
      files.push(file);
      headingAt = lines.push(clip(`${file.path} +0 -0`)) - 1;
      inHunk = false;
      continue;
    }
    if (!file) continue;
    // Git's text after the second "@@" is a guess at the enclosing function and often wrong.
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      inHunk = true;
      lines.push(`@@ line ${hunk[1]}`);
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("+")) file.additions++;
    else if (raw.startsWith("-")) file.deletions++;
    else if (!raw.startsWith(" ")) continue;
    lines.push(clip(raw));
    lines[headingAt] = clip(`${file.path} +${file.additions} -${file.deletions}`);
  }
  return {
    title: clip(title),
    files,
    lines: lines.slice(0, PR_DETAIL_MAX_LINES),
    omittedLines: Math.max(0, lines.length - PR_DETAIL_MAX_LINES),
  };
}
