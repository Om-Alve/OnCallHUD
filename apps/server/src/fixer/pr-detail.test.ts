import { describe, expect, it } from "vitest";
import { pullRequestDetail } from "./pr-detail";

const DIFF = [
  "diff --git a/src/cart.ts b/src/cart.ts",
  "index 1111111..2222222 100644",
  "--- a/src/cart.ts",
  "+++ b/src/cart.ts",
  "@@ -10,4 +10,5 @@ export function total(cart) {",
  " function first(cart) {",
  "-\treturn cart.items[0].price;   ",
  "+\tif (cart.items.length === 0) return 0;",
  "+\treturn cart.items[0].price;",
  "   ",
  "\\ No newline at end of file",
  "diff --git a/docs/notes.md b/docs/notes.md",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/docs/notes.md",
  "@@ -0,0 +1 @@",
  "+Empty carts price at 0.",
  "",
].join("\n");

describe("pullRequestDetail", () => {
  it("keeps per-file headings, hunk lines and code lines with their markers", () => {
    expect(pullRequestDetail("Guard the empty cart", DIFF)).toEqual({
      title: "Guard the empty cart",
      files: [
        { path: "src/cart.ts", additions: 2, deletions: 1 },
        { path: "docs/notes.md", additions: 1, deletions: 0 },
      ],
      lines: [
        "src/cart.ts +2 -1",
        "@@ line 10",
        " function first(cart) {",
        "-  return cart.items[0].price;",
        "+  if (cart.items.length === 0) return 0;",
        "+  return cart.items[0].price;",
        " ",
        "docs/notes.md +1 -0",
        "@@ line 1",
        "+Empty carts price at 0.",
      ],
      omittedLines: 0,
    });
  });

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

  it("returns no lines for an empty diff", () => {
    expect(pullRequestDetail("t", "")).toEqual({
      title: "t",
      files: [],
      lines: [],
      omittedLines: 0,
    });
  });
});
