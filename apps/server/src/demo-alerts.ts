import type { AlertFacts } from "@oncall-hud/protocol/v2";
import { z } from "zod";
import { loadFixtureAlert } from "./sentry";

/**
 * The crashes `POST /api/demo/trigger-crash` can fake without a demo app:
 * checkout: the recorded Sentry alert, the empty-cart crash in firstItemPromotion;
 * checkout-preview: another issue thrown in the same function of the same release, which joins
 *   the checkout incident by its group key;
 * inventory: an unrelated crash in another function, which opens its own incident.
 * Each has a fixed Sentry issue id, so triggering one again is a repeat of that issue.
 */
export const DemoCrashSchema = z.enum(["checkout", "checkout-preview", "inventory"]);
export type DemoCrash = z.infer<typeof DemoCrashSchema>;

export function demoAlert(crash: DemoCrash): AlertFacts {
  // The recorded event's time is days old; a fake incident has no real first sighting.
  const { firstSeenAt: _, ...checkout } = loadFixtureAlert();
  const [top, ...rest] = checkout.stack ?? [];
  switch (crash) {
    case "checkout":
      return checkout;
    case "checkout-preview":
      return {
        ...checkout,
        issueId: "7867363999",
        title: "TypeError: Cannot read properties of undefined (reading 'length')",
        culprit: "POST /checkout/preview",
        issueUrl: checkout.issueUrl.replace("7867363950", "7867363999"),
        ...(top ? { stack: [{ ...top, line: top.line + 3 }, ...rest] } : {}),
      };
    case "inventory": {
      const file = top ? top.file.replace(/checkout\.ts$/, "inventory.ts") : "src/inventory.ts";
      return {
        ...checkout,
        issueId: "7867364100",
        title: "RangeError: Invalid array length",
        culprit: "POST /inventory/reserve",
        issueUrl: checkout.issueUrl.replace("7867363950", "7867364100"),
        level: "error",
        stack: [{ file, line: 41, function: "reserveStock", inApp: true }, ...rest.slice(1)],
      };
    }
  }
}
