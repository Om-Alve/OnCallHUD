import { describe, expect, it } from "vitest";
import { groupKey } from "./grouping";
import { alert } from "./test-fixtures";

const KEY =
  "suspect|checkout-api|checkout-api@2.14.3|/srv/checkout-api/src/checkout.ts|firstItemPromotion";

describe("groupKey", () => {
  it("separates releases and services", () => {
    expect(groupKey({ ...alert, release: "checkout-api@2.14.4" })).not.toBe(KEY);
    expect(groupKey({ ...alert, service: "cart-api" })).not.toBe(KEY);
  });

  it("skips frames outside the app", () => {
    const stack = [
      { file: "/srv/checkout-api/node_modules/x/index.js", line: 3, function: "f", inApp: false },
      ...(alert.stack ?? []),
    ];
    expect(groupKey({ ...alert, stack })).toBe(KEY);
  });

  it("never groups an alert without a release or an in-app frame", () => {
    const { release: _release, ...noRelease } = alert;
    expect(groupKey(noRelease)).toBe("issue:7867363950");
    const { stack: _stack, ...noStack } = alert;
    expect(groupKey(noStack)).toBe("issue:7867363950");
    const outside = (alert.stack ?? []).map((frame) => ({ ...frame, inApp: false }));
    expect(groupKey({ ...alert, stack: outside })).toBe("issue:7867363950");
  });

  it("adds the line for an anonymous function", () => {
    const stack = [
      { file: "/srv/checkout-api/src/app.ts", line: 69, function: "<anonymous>", inApp: true },
    ];
    expect(groupKey({ ...alert, stack })).toBe(
      "suspect|checkout-api|checkout-api@2.14.3|/srv/checkout-api/src/app.ts|<anonymous>:69",
    );
  });
});
