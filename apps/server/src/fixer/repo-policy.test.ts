import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  describePolicy,
  parseRepoPolicy,
  protectingGlob,
  type RepoPolicy,
} from "./repo-policy";

describe("parseRepoPolicy", () => {
  it("reads every field, in seconds on disk and milliseconds in memory", () => {
    const policy = parseRepoPolicy(
      JSON.stringify({
        install: { command: ["pip", "install", "-r", "requirements.txt"], timeoutSeconds: 300 },
        test: { command: ["pytest", "-q"], report: "exit-code", timeoutSeconds: 90 },
        protectedPaths: ["migrations/**", "conftest.py"],
        limits: { maxFiles: 3, maxLines: 40 },
      }),
      "main",
    );
    expect(policy).toEqual({
      source: ".oncall-hud.json on main",
      install: { command: ["pip", "install", "-r", "requirements.txt"], timeoutMs: 300_000 },
      test: { command: ["pytest", "-q"], report: "exit-code", timeoutMs: 90_000 },
      protectedPaths: ["migrations/**", "conftest.py"],
      limits: { maxFiles: 3, maxLines: 40 },
    });
  });

  it("needs only the test command and report; no install step when install is left out", () => {
    expect(
      parseRepoPolicy('{"test":{"command":["go","test","-v","./..."],"report":"go-test"}}', "main"),
    ).toEqual({
      source: ".oncall-hud.json on main",
      install: undefined,
      test: { command: ["go", "test", "-v", "./..."], report: "go-test", timeoutMs: 60_000 },
      protectedPaths: [],
      limits: {},
    });
  });

  it.each([
    ["{ test: 1 }", ".oncall-hud.json on main is not valid JSON"],
    [
      "{}",
      ".oncall-hud.json on main is invalid: test: Invalid input: expected object, received undefined",
    ],
    [
      '{"test":{"command":[],"report":"tap"}}',
      ".oncall-hud.json on main is invalid: test.command: Too small: expected array to have >=1 items",
    ],
    [
      '{"test":{"command":["npm","test"],"report":"jest"}}',
      '.oncall-hud.json on main is invalid: test.report: Invalid option: expected one of "tap"|"unittest"|"go-test"|"vitest"|"exit-code"',
    ],
    [
      '{"test":{"command":["npm","test"],"report":"tap","timeoutSeconds":3600}}',
      ".oncall-hud.json on main is invalid: test.timeoutSeconds: Too big: expected number to be <=600",
    ],
    [
      '{"test":{"command":["npm","test"],"report":"tap"},"protectedPaths":["../secrets"]}',
      ".oncall-hud.json on main is invalid: protectedPaths.0: must be a path relative to the repository root, with / separators and no ..",
    ],
    [
      '{"test":{"command":["npm","test"],"report":"tap"},"tools":["shell"]}',
      '.oncall-hud.json on main is invalid: the file: Unrecognized key: "tools"',
    ],
  ])("refuses %s with one line the lens can show", (text, message) => {
    expect(() => parseRepoPolicy(text, "main")).toThrow(new Error(message));
  });
});

describe("protectingGlob", () => {
  const policy: RepoPolicy = {
    ...DEFAULT_POLICY,
    protectedPaths: ["migrations", "config/*.yml", "**/fixtures/**", "src/auth.ts"],
  };

  it.each([
    ["migrations/0001_init.sql", "migrations"],
    ["config/prod.yml", "config/*.yml"],
    ["test/fixtures/cart.json", "**/fixtures/**"],
    ["fixtures/a/b.json", "**/fixtures/**"],
    ["src/auth.ts", "src/auth.ts"],
  ])("protects %s with %s", (path, glob) => {
    expect(protectingGlob(policy, path)).toBe(glob);
  });

  it.each(["config/nested/prod.yml", "src/auth.test.ts", "migrations.md", "src/checkout.ts"])(
    "leaves %s editable",
    (path) => {
      expect(protectingGlob(policy, path)).toBeUndefined();
    },
  );
});

describe("describePolicy", () => {
  it("names the test command, the protected paths and the limits for the prompt", () => {
    expect(
      describePolicy({
        ...DEFAULT_POLICY,
        source: ".oncall-hud.json on main",
        protectedPaths: ["src/instrument.ts"],
        limits: { maxFiles: 4, maxLines: 80 },
      }),
    ).toBe(
      [
        "Repository rules (from .oncall-hud.json on main):",
        "- run_tests runs `npm test`.",
        "- You may not edit: src/instrument.ts.",
        "- The whole change, tests included, may touch at most 4 files and 80 changed lines.",
      ].join("\n"),
    );
  });

  it("tells the model to change a test file when the runner gives no count", () => {
    expect(
      describePolicy({
        ...DEFAULT_POLICY,
        test: { command: ["sh", "run-tests.sh"], report: "exit-code", timeoutMs: 1000 },
      }),
    ).toBe(
      [
        "Repository rules (from the default npm rules):",
        "- run_tests runs `sh run-tests.sh`; it reports pass or fail only, so add or change a test file for the regression test.",
      ].join("\n"),
    );
  });
});
