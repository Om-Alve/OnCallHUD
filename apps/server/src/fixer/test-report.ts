import type { TestReport } from "./repo-policy";
import { parseTapSummary, type TestSummary, tapFailures } from "./tap";

export interface TestRun extends TestSummary {
  ok: boolean;
  /** False when the runner's output gives no count, so passed, failed and total are 0. */
  counted: boolean;
  failures: string;
  timedOut: boolean;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matches terminal colour codes
const ANSI = /\u001b\[[0-9;]*m/g;

/** `Ran 4 tests in 0.001s` then `OK`, `OK (skipped=1)` or `FAILED (failures=1, errors=1)`. */
export function parseUnittestSummary(output: string): TestSummary | undefined {
  const ran = [...output.matchAll(/^Ran (\d+) tests? in /gm)].at(-1)?.[1];
  const verdict = [...output.matchAll(/^(OK|FAILED)(?: \((.*)\))?\s*$/gm)].at(-1);
  if (ran === undefined || verdict === undefined) return undefined;
  const counts = new Map<string, number>();
  for (const part of (verdict[2] ?? "").split(",")) {
    const [key, value] = part.trim().split("=");
    if (key && value) counts.set(key, Number(value));
  }
  const total = Number(ran);
  const failed =
    (counts.get("failures") ?? 0) +
    (counts.get("errors") ?? 0) +
    (counts.get("unexpected successes") ?? 0);
  return { passed: total - failed - (counts.get("skipped") ?? 0), failed, total };
}

/** Counts `--- PASS`, `--- FAIL` and `--- SKIP` lines from `go test -v`, subtests included. */
export function parseGoTestSummary(output: string): TestSummary | undefined {
  const results = [...output.matchAll(/^\s*--- (PASS|FAIL|SKIP): /gm)].map((match) => match[1]);
  if (results.length === 0) return undefined;
  const passed = results.filter((result) => result === "PASS").length;
  const failed = results.filter((result) => result === "FAIL").length;
  return { passed, failed, total: results.length };
}

/** The `Tests  1 failed | 3 passed | 1 skipped (5)` line vitest prints at the end. */
export function parseVitestSummary(output: string): TestSummary | undefined {
  const line = [...output.replace(ANSI, "").matchAll(/^\s*Tests\s+(.+?)\s*\((\d+)\)\s*$/gm)].at(-1);
  if (!line?.[1] || !line[2]) return undefined;
  const count = (name: string) => Number(line[1]?.match(new RegExp(`(\\d+) ${name}`))?.[1] ?? 0);
  return { passed: count("passed"), failed: count("failed"), total: Number(line[2]) };
}

const PARSERS: Record<
  Exclude<TestReport, "exit-code">,
  (output: string) => TestSummary | undefined
> = {
  tap: parseTapSummary,
  unittest: parseUnittestSummary,
  "go-test": parseGoTestSummary,
  vitest: parseVitestSummary,
};

const NO_COUNT = { passed: 0, failed: 0, total: 0 };

/** Judges one finished test command by the report format the repository named. */
export function readTestRun(
  report: TestReport,
  result: { code: number | null; output: string; timedOut: boolean },
): TestRun {
  const finished = result.code === 0 && !result.timedOut;
  const tail = () =>
    result.timedOut ? "the test run timed out" : result.output.replace(ANSI, "").slice(-2000);
  if (report === "exit-code") {
    return {
      ...NO_COUNT,
      ok: finished,
      counted: false,
      failures: finished ? "" : tail(),
      timedOut: result.timedOut,
    };
  }
  const summary = PARSERS[report](result.output) ?? NO_COUNT;
  const ok =
    finished && summary.total > 0 && summary.failed === 0 && summary.passed === summary.total;
  const failures = ok ? "" : (report === "tap" ? tapFailures(result.output) : "") || tail();
  return { ...summary, ok, counted: true, failures, timedOut: result.timedOut };
}
