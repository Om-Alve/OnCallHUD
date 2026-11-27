import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { groupKey } from "@oncall-hud/protocol/v2";
import { FIXTURE_PATH, loadFixtureAlert, parseSentryEventAlert } from "./sentry";

const APP = "/Users/om/.t3/worktrees/oncall-hud/t3-5fd43749/oncall-hud/demo/checkout-api";

describe("parseSentryEventAlert", () => {
  it("reads the real fixture with its stack innermost first", () => {
    expect(loadFixtureAlert()).toEqual({
      issueId: "7867363950",
      service: "checkout-api",
      title: "TypeError: Cannot read properties of undefined (reading 'price')",
      culprit: "POST /checkout",
      issueUrl: "https://none-w04.sentry.io/issues/7867363950/",
      level: "error",
      environment: "production",
      release: "checkout-api@2.14.3",
      firstSeenAt: Date.UTC(2026, 10, 25, 16, 59, 22, 447),
      stack: [
        { file: `${APP}/src/checkout.ts`, line: 70, function: "firstItemPromotion", inApp: true },
        { file: `${APP}/src/checkout.ts`, line: 76, function: "priceCart", inApp: true },
        { file: `${APP}/src/app.ts`, line: 69, function: "<anonymous>", inApp: true },
        {
          file: `${APP}/node_modules/router/lib/layer.js`,
          line: 110,
          function: "Layer.__apm$wrapped",
          inApp: false,
        },
        {
          file: `${APP}/node_modules/router/lib/layer.js`,
          line: 131,
          function: "__apm$traced",
          inApp: false,
        },
        {
          file: `${APP}/node_modules/router/lib/layer.js`,
          line: 158,
          function: "<anonymous>",
          inApp: false,
        },
        { file: "node:diagnostics_channel", line: 168, function: "run", inApp: false },
        {
          file: "node:internal/async_local_storage/async_hooks",
          line: 80,
          function: "AsyncLocalStorage.run",
          inApp: false,
        },
        { file: "node:diagnostics_channel", line: 100, function: "<anonymous>", inApp: false },
        {
          file: "node:diagnostics_channel",
          line: 177,
          function: "Channel.runStores",
          inApp: false,
        },
      ],
    });
  });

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

  it("leaves the environment and release out when the event has none", () => {
    const payload = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    payload.data.event.environment = null;
    delete payload.data.event.release;
    const parsed = parseSentryEventAlert(payload);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.alert).not.toHaveProperty("environment");
    expect(parsed.alert).not.toHaveProperty("release");
    expect(groupKey(parsed.alert)).toBe("issue:7867363950");
  });
});
