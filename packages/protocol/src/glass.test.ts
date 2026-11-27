import { describe, expect, it } from "vitest";
import { fitToBytes, fitToGlass, toLensCode, utf8Length } from "./glass";

describe("fitToGlass", () => {
  it("cuts over-length text to exactly maxChars including the ellipsis", () => {
    const fitted = fitToGlass("Null cart.items in v2.14.3 at checkout.ts:84", 20);
    expect(fitted).toBe("Null cart.items in …");
    expect(fitted.length).toBe(20);
  });
});

describe("toLensCode", () => {
  it("swaps check marks and shows every glyph the lens cannot draw as ?", () => {
    expect(toLensCode('+  log("✓ done 🚨 ⚠")')).toBe('+  log("√ done ? ?")');
  });
});

describe("utf8Length", () => {
  it("counts one to four bytes a character", () => {
    expect(utf8Length("a·√😀")).toBe(1 + 2 + 3 + 4);
  });
});

describe("fitToBytes", () => {
  it("cuts at a whole character and ends in an ellipsis", () => {
    expect(fitToBytes("·····", 8)).toBe("··…");
    expect(utf8Length(fitToBytes("√".repeat(400), 999))).toBe(999);
  });
});
