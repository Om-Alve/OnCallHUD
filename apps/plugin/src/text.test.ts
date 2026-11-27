import { formatDuration } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { fitWidth, glassText, textWidth, wrapBalanced } from "./text";

describe("wrapBalanced", () => {
  it("keeps text that fits on one line", () => {
    expect(wrapBalanced("Null cart.items in v2.14.3", 250, 2)).toEqual([
      "Null cart.items in v2.14.3",
    ]);
  });

  it("breaks after an arrow rather than starting a line with it", () => {
    expect(wrapBalanced(glassText("Guard empty cart -> return 400"), 250, 2)).toEqual([
      "Guard empty cart →",
      "return 400",
    ]);
  });

  it("never leaves a short tail such as (PR3) alone on a line", () => {
    expect(wrapBalanced("Guard empty cart.items and return 400 (PR3)", 250, 2)).toEqual([
      "Guard empty cart.items",
      "and return 400 (PR3)",
    ]);
  });

  it("balances two lines when there is no phrase boundary", () => {
    expect(wrapBalanced("Null cart.items from v2.14.3 (cart.ts)", 250, 2)).toEqual([
      "Null cart.items from",
      "v2.14.3 (cart.ts)",
    ]);
  });

  it("cuts the last line with an ellipsis when the text needs more lines", () => {
    const lines = wrapBalanced("one two three four five six seven eight nine ten eleven", 100, 2);
    expect(lines).toEqual(["one two", "three four…"]);
    for (const line of lines) expect(textWidth(line)).toBeLessThanOrEqual(100);
  });
});

describe("fitWidth", () => {
  it("leaves fitting text alone and cuts the rest to the width with an ellipsis", () => {
    expect(fitWidth("PR #412", 200)).toBe("PR #412");
    expect(fitWidth("Compare the failing request payloads", 150)).toBe("Compare the fa…");
    expect(textWidth(fitWidth("Compare the failing request payloads", 150))).toBeLessThanOrEqual(
      150,
    );
  });
});

describe("glassText", () => {
  it("turns -> into the arrow glyph", () => {
    expect(glassText("Guard empty cart->return 400")).toBe("Guard empty cart → return 400");
  });
});

describe("formatDuration", () => {
  it("says spans in plain words", () => {
    expect(formatDuration(48_000)).toBe("48 s");
    expect(formatDuration(134_400)).toBe("2 min 14 s");
    expect(formatDuration(180_000)).toBe("3 min");
    expect(formatDuration(3_900_000)).toBe("1 h 5 min");
    expect(formatDuration(-5)).toBe("0 s");
  });
});
