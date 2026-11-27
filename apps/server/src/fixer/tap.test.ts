import { describe, expect, it } from "vitest";
import { parseTapSummary } from "./tap";

describe("parseTapSummary", () => {
  it("returns undefined when the runner printed no summary", () => {
    expect(parseTapSummary("SyntaxError: Unexpected token")).toBeUndefined();
  });
});
