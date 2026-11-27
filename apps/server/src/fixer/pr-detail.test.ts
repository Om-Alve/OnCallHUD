import { describe, expect, it } from "vitest";
import { pullRequestDetail } from "./pr-detail";

describe("pullRequestDetail", () => {
  it("caps the lines at 120 and counts the rest", () => {
    const added = Array.from({ length: 130 }, (_, i) => `+line ${i}`);
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "@@ -0,0 +1,130 @@",
      ...added,
      `+${"x".repeat(200)}`,
    ].join("\n");
    const detail = pullRequestDetail("t", diff);
    expect(detail.files).toEqual([{ path: "a.ts", additions: 131, deletions: 0 }]);
    expect(detail.lines).toHaveLength(120);
    expect(detail.lines.slice(0, 3)).toEqual(["a.ts +131 -0", "@@ line 1", "+line 0"]);
    expect(detail.lines.at(-1)).toBe("+line 117");
    expect(detail.omittedLines).toBe(13);
  });

  it("cuts a long line to 160 characters ending in an ellipsis", () => {
    const diff = ["diff --git a/a.ts b/a.ts", "@@ -1 +1 @@", `+${"x".repeat(200)}`].join("\n");
    expect(pullRequestDetail("t", diff).lines[2]).toBe(`+${"x".repeat(158)}…`);
  });
});
