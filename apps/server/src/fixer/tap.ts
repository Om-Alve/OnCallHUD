export interface TestSummary {
  passed: number;
  failed: number;
  total: number;
}

function count(output: string, name: string): number | undefined {
  const matches = [...output.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, "gm"))];
  const last = matches.at(-1)?.[1];
  return last === undefined ? undefined : Number(last);
}

/**
 * Reads the summary node:test prints at the end of TAP output. Returns undefined when the
 * output has no summary, e.g. when the runner crashed before it could print one.
 */
export function parseTapSummary(output: string): TestSummary | undefined {
  const total = count(output, "tests");
  const passed = count(output, "pass");
  if (total === undefined || passed === undefined) return undefined;
  return { passed, failed: count(output, "fail") ?? total - passed, total };
}

const NOISE = /^\s*(duration_ms|type|failureType|code|name|operator|location):/;

function indent(line: string): number {
  return line.length - line.trimStart().length;
}

/** The `not ok` lines with the useful part of the YAML block under each, trimmed to fit. */
export function tapFailures(output: string, maxChars = 3000): string {
  const kept: string[] = [];
  let inFailure = false;
  let skipDeeperThan: number | undefined;
  for (const line of output.split("\n")) {
    if (skipDeeperThan !== undefined) {
      if (line.trim() === "" || indent(line) > skipDeeperThan) continue;
      skipDeeperThan = undefined;
    }
    if (/^\s*not ok \d+/.test(line)) {
      inFailure = true;
      kept.push(line);
      continue;
    }
    if (/^\s*ok \d+/.test(line) || /^\s*# Subtest/.test(line) || /^# /.test(line)) {
      inFailure = false;
      continue;
    }
    if (!inFailure || NOISE.test(line) || /^\s*(---|\.\.\.|\d+\.\.\d+)\s*$/.test(line)) continue;
    if (/^\s*stack: \|-/.test(line)) {
      skipDeeperThan = indent(line);
      continue;
    }
    kept.push(line);
  }
  const text = kept.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(truncated)` : text;
}
