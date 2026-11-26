import { describe, expect, it } from "vitest";
import { fitToBytes, fitToGlass, toLensCode, toLensGlyphs, utf8Length } from "./glass";

describe("fitToGlass", () => {
  it("returns text that fits unchanged", () => {
    expect(fitToGlass("Null cart.items", 38)).toBe("Null cart.items");
  });

  it("returns text of exactly maxChars unchanged", () => {
    expect(fitToGlass("0123456789", 10)).toBe("0123456789");
  });

  it("cuts over-length text to exactly maxChars including the ellipsis", () => {
    const fitted = fitToGlass("Null cart.items in v2.14.3 at checkout.ts:84", 20);
    expect(fitted).toBe("Null cart.items in …");
    expect(fitted.length).toBe(20);
  });

  it("drops an emoji that would be split at the cut point", () => {
    const fitted = fitToGlass(`${"a".repeat(8)}😀tail`, 10);
    expect(fitted).toBe("aaaaaaaa…");
    expect(fitted.length).toBe(9);
  });

  it("keeps an emoji that ends right before the ellipsis", () => {
    expect(fitToGlass(`${"a".repeat(7)}😀tail`, 10)).toBe("aaaaaaa😀…");
  });
});

describe("toLensGlyphs", () => {
  it("swaps the check and cross marks for the ones the lens draws", () => {
    expect(toLensGlyphs("Draft PR #17 · tests 17/17 ✓")).toBe("Draft PR #17 · tests 17/17 √");
    expect(toLensGlyphs("✔ done ✗ failed ❌ rejected")).toBe("√ done × failed × rejected");
  });

  it("turns -> into an arrow", () => {
    expect(toLensGlyphs("Guard empty cart -> return 400")).toBe("Guard empty cart → return 400");
  });

  it("drops emoji and other glyphs the lens leaves blank and closes the gaps", () => {
    expect(toLensGlyphs("🚨 Roll back ⚠ the deploy ⟳")).toBe("Roll back the deploy");
    expect(toLensGlyphs("Check   the ✅ release")).toBe("Check the release");
  });

  it("keeps the safe symbols, ASCII and line breaks", () => {
    expect(toLensGlyphs("● 42 err/m ▲ · 19:00–19:14\n■ step … done")).toBe(
      "● 42 err/m ▲ · 19:00–19:14\n■ step … done",
    );
  });
});

describe("toLensCode", () => {
  it("keeps the diff marker and indentation, and turns tabs into two spaces", () => {
    expect(toLensCode("+\tif (!cart) return 0;   ")).toBe("+  if (!cart) return 0;");
    expect(toLensCode("     const a = b->c;")).toBe("     const a = b->c;");
  });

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
  it("returns text within the limit unchanged", () => {
    expect(fitToBytes("··", 4)).toBe("··");
  });

  it("cuts at a whole character and ends in an ellipsis", () => {
    expect(fitToBytes("·····", 8)).toBe("··…");
    expect(utf8Length(fitToBytes("√".repeat(400), 999))).toBe(999);
  });
});
