import { describe, expect, it } from "vitest";
import {
  parseGoTestSummary,
  parseUnittestSummary,
  parseVitestSummary,
  readTestRun,
} from "./test-report";

// Each output below was captured from the real runner on this machine (Python 3.15, Go 1.27,
// vitest 5.1) on a suite with a pass, a failure, an error or failed subtest, and a skip.
const UNITTEST_FAILING = `.FEs
======================================================================
ERROR: test_c (tests.test_x.T.test_c)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/tmp/pp/tests/test_x.py", line 9, in test_c
    raise RuntimeError("x")
RuntimeError: x

======================================================================
FAIL: test_b (tests.test_x.T.test_b)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/tmp/pp/tests/test_x.py", line 7, in test_b
    self.assertEqual(1, 2)
AssertionError: 1 != 2

----------------------------------------------------------------------
Ran 4 tests in 0.000s

FAILED (failures=1, errors=1, skipped=1)
`;

const UNITTEST_PASSING = `.
----------------------------------------------------------------------
Ran 1 test in 0.000s

OK
`;

const GO_FAILING = `=== RUN   TestAdd
--- PASS: TestAdd (0.00s)
=== RUN   TestTable
=== RUN   TestTable/one
=== RUN   TestTable/two
    gg_test.go:13: want 2
--- FAIL: TestTable (0.00s)
    --- PASS: TestTable/one (0.00s)
    --- FAIL: TestTable/two (0.00s)
=== RUN   TestSkip
    gg_test.go:16: no
--- SKIP: TestSkip (0.00s)
FAIL
FAIL	example.com/gg	0.366s
=== RUN   TestSub
--- PASS: TestSub (0.00s)
PASS
ok  	example.com/gg/sub	0.746s
FAIL
`;

const ESC = "\u001b";
const VITEST_FAILING = [
  ` ${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m x.test.js${ESC}[2m > ${ESC}[22mb`,
  "",
  `${ESC}[2m Test Files ${ESC}[22m ${ESC}[1m${ESC}[31m1 failed${ESC}[39m${ESC}[22m${ESC}[90m (1)${ESC}[39m`,
  `${ESC}[2m      Tests ${ESC}[22m ${ESC}[1m${ESC}[31m1 failed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[1m${ESC}[32m1 passed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[33m1 skipped${ESC}[39m${ESC}[2m | ${ESC}[22m${ESC}[90m1 todo${ESC}[39m${ESC}[90m (4)${ESC}[39m`,
  `${ESC}[2m   Start at ${ESC}[22m 11:04:51`,
].join("\n");

const VITEST_PASSING = `
 Test Files  6 passed (6)
      Tests  175 passed (175)
   Start at  11:04:46
`;

describe("test output parsers", () => {
  it("counts unittest's summary, with errors as failures and skips as not passed", () => {
    expect(parseUnittestSummary(UNITTEST_FAILING)).toEqual({ passed: 1, failed: 2, total: 4 });
    expect(parseUnittestSummary(UNITTEST_PASSING)).toEqual({ passed: 1, failed: 0, total: 1 });
  });

  it("counts every go test -v result line, subtests included", () => {
    expect(parseGoTestSummary(GO_FAILING)).toEqual({ passed: 3, failed: 2, total: 6 });
  });

  it("reads vitest's Tests line through its colour codes", () => {
    expect(parseVitestSummary(VITEST_FAILING)).toEqual({ passed: 1, failed: 1, total: 4 });
    expect(parseVitestSummary(VITEST_PASSING)).toEqual({ passed: 175, failed: 0, total: 175 });
  });

  it.each([
    ["unittest", parseUnittestSummary],
    ["go-test", parseGoTestSummary],
    ["vitest", parseVitestSummary],
  ])("%s gives no count when the runner crashed before its summary", (_, parse) => {
    expect(parse("SyntaxError: invalid syntax\n")).toBeUndefined();
  });
});

describe("readTestRun", () => {
  it("passes a counted run only when every counted test passed and the command exited 0", () => {
    expect(readTestRun("unittest", { code: 0, output: UNITTEST_PASSING, timedOut: false })).toEqual(
      { passed: 1, failed: 0, total: 1, ok: true, counted: true, failures: "", timedOut: false },
    );
    const failing = readTestRun("go-test", { code: 1, output: GO_FAILING, timedOut: false });
    expect(failing).toMatchObject({ passed: 3, failed: 2, total: 6, ok: false, counted: true });
    expect(failing.failures).toContain("--- FAIL: TestTable/two");
  });

  it("fails a run whose output it cannot count, even when the command exited 0", () => {
    expect(readTestRun("vitest", { code: 0, output: "done\n", timedOut: false })).toMatchObject({
      total: 0,
      ok: false,
      counted: true,
      failures: "done\n",
    });
  });

  it("judges an exit-code run by its exit code alone and says it has no count", () => {
    expect(readTestRun("exit-code", { code: 0, output: "all passed\n", timedOut: false })).toEqual({
      passed: 0,
      failed: 0,
      total: 0,
      ok: true,
      counted: false,
      failures: "",
      timedOut: false,
    });
    expect(
      readTestRun("exit-code", { code: 1, output: "greet Ann failed\n", timedOut: false }),
    ).toMatchObject({ ok: false, counted: false, failures: "greet Ann failed\n" });
    expect(readTestRun("exit-code", { code: null, output: "", timedOut: true })).toMatchObject({
      ok: false,
      failures: "the test run timed out",
      timedOut: true,
    });
  });
});
