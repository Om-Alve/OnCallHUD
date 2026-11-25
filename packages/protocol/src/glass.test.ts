import { describe, expect, it } from "vitest";
import { fitToGlass } from "./glass";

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
