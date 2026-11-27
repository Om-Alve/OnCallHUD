import { readFileSync } from "node:fs";
import { groupKey } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { FIXTURE_PATH, loadFixtureAlert, parseSentryEventAlert } from "./sentry";

const APP = "/Users/om/.t3/worktrees/oncall-hud/t3-5fd43749/oncall-hud/demo/checkout-api";

describe("parseSentryEventAlert", () => {
  it("opens an alert without a stack when the exception data is missing or malformed", () => {
    const payload = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    payload.data.event.exception = { values: "not a list" };
    const parsed = parseSentryEventAlert(payload);
    expect(parsed.ok && parsed.alert.stack).toBe(undefined);
    expect(parsed.ok && parsed.alert.issueId).toBe("7867363950");
  });

  it("groups by release and the innermost in-app frame", () => {
    expect(groupKey(loadFixtureAlert())).toBe(
      `suspect|checkout-api|checkout-api@2.14.3|${APP}/src/checkout.ts|firstItemPromotion`,
    );
  });
});
