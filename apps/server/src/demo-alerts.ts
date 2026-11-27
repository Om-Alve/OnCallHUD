import type { AlertFacts } from "@oncall-hud/protocol";
import { z } from "zod";
import { FAKE_INVENTORY_ISSUE_ID, FAKE_INVENTORY_SERVICE } from "./fakes";
import { loadFixtureAlert } from "./sentry";

/**
 * The crashes `POST /api/demo/trigger-crash` can fake without a demo app:
 * checkout: the recorded Sentry alert, the empty-cart crash in firstItemPromotion;
 * checkout-preview: another issue thrown in the same function of the same release, which joins
 *   the checkout incident by its group key;
 * inventory: an unrelated crash in another service, inventory-api, which opens its own incident.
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
        issueUrl: checkout.issueUrl.replace(checkout.issueId, "7867363999"),
        ...(top ? { stack: [{ ...top, line: top.line + 3 }, ...rest] } : {}),
      };
    case "inventory":
      return {
        ...checkout,
        issueId: FAKE_INVENTORY_ISSUE_ID,
        service: FAKE_INVENTORY_SERVICE,
        title: "RangeError: Invalid array length",
        culprit: "POST /inventory/reserve",
        issueUrl: checkout.issueUrl.replace(checkout.issueId, FAKE_INVENTORY_ISSUE_ID),
        level: "error",
        release: `${FAKE_INVENTORY_SERVICE}@1.8.0`,
        stack: [
          {
            file: "/srv/inventory-api/src/inventory.ts",
            line: 41,
            function: "reserveStock",
            inApp: true,
          },
          { file: "/srv/inventory-api/src/app.ts", line: 57, function: "<anonymous>", inApp: true },
        ],
      };
  }
}
