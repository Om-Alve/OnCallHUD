import { describe, expect, it } from "vitest";
import { parseTapSummary, tapFailures } from "./tap";

const PASSING = `TAP version 13
# Subtest: pricing
    # Subtest: sums price times quantity
    ok 1 - sums price times quantity
      ---
      duration_ms: 0.356125
      type: 'test'
      ...
    1..1
ok 1 - pricing
1..1
# tests 16
# suites 2
# pass 16
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 203.4885
`;

const FAILING = `TAP version 13
# Subtest: checkout
    # Subtest: returns 400 on empty cart
    not ok 1 - returns 400 on empty cart
      ---
      duration_ms: 0.468875
      type: 'test'
      location: '/private/tmp/tapf/a.test.mjs:4:3'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:

        500 !== 400

      code: 'ERR_ASSERTION'
      name: 'AssertionError'
      expected: 400
      actual: 500
      operator: 'strictEqual'
      stack: |-
        TestContext.<anonymous> (file:///private/tmp/tapf/a.test.mjs:4:52)
        Test.runInAsyncScope (node:async_hooks:214:14)
      ...
    # Subtest: prices a cart
    ok 2 - prices a cart
      ---
      duration_ms: 0.040292
      type: 'test'
      ...
    1..2
not ok 1 - checkout
  ---
  duration_ms: 0.867875
  type: 'suite'
  location: '/private/tmp/tapf/a.test.mjs:3:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
# tests 2
# suites 1
# pass 1
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 30.559416
`;

describe("parseTapSummary", () => {
  it("reads a passing node:test summary", () => {
    expect(parseTapSummary(PASSING)).toEqual({ passed: 16, failed: 0, total: 16 });
  });

  it("reads a failing node:test summary", () => {
    expect(parseTapSummary(FAILING)).toEqual({ passed: 1, failed: 1, total: 2 });
  });

  it("returns undefined when the runner printed no summary", () => {
    expect(parseTapSummary("SyntaxError: Unexpected token")).toBeUndefined();
  });
});

describe("tapFailures", () => {
  it("keeps the failing test and its assertion without stack or timing noise", () => {
    expect(tapFailures(FAILING)).toBe(
      [
        "    not ok 1 - returns 400 on empty cart",
        "      error: |-",
        "        Expected values to be strictly equal:",
        "",
        "        500 !== 400",
        "",
        "      expected: 400",
        "      actual: 500",
        "not ok 1 - checkout",
        "  error: '1 subtest failed'",
      ].join("\n"),
    );
  });

  it("is empty for a passing run", () => {
    expect(tapFailures(PASSING)).toBe("");
  });
});
