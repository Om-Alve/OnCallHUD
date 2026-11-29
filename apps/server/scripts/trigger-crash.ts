// Fires the demo crash on a running server, as `pnpm demo:control`'s Trigger button does: the
// script pairs itself as the device "demo:crash" with OWNER_SECRET and posts to
// /api/demo/trigger-crash. Usage: pnpm demo:crash [--server <url>] [--crash checkout|cart-quantity|currency|inventory]
import { parseArgs } from "node:util";
import { bearer } from "@oncall-hud/protocol";
import { pairReplacing } from "../src/owner-client";
import { ownerTarget } from "./owner-env";

const { values } = parseArgs({
  options: { server: { type: "string" }, crash: { type: "string" } },
});
const { server, ownerSecret } = ownerTarget(values.server);
try {
  const { token } = await pairReplacing(server, ownerSecret, "demo:crash");
  const response = await fetch(new URL("/api/demo/trigger-crash", server), {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify(values.crash === undefined ? {} : { crash: values.crash }),
  });
  console.log(response.status, await response.text());
  if (!response.ok) process.exit(1);
} catch (error) {
  console.error(`demo:crash: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
