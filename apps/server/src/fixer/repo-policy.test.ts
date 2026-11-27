import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, parseRepoPolicy, protectingGlob, type RepoPolicy } from "./repo-policy";

describe("parseRepoPolicy", () => {
  it.each([
    ["{ test: 1 }", ".oncall-hud.json on main is not valid JSON"],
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
    ["config/prod.yml", "config/*.yml"],
    ["test/fixtures/cart.json", "**/fixtures/**"],
    ["fixtures/a/b.json", "**/fixtures/**"],
  ])("protects %s with %s", (path, glob) => {
    expect(protectingGlob(policy, path)).toBe(glob);
  });
});
