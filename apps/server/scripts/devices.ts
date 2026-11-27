// Lists the paired glasses, or revokes one, as the owner.
// Usage: pnpm --filter @oncall-hud/server devices [list | revoke <deviceId>] [--server <url>]
import { parseArgs } from "node:util";
import { listDevices, revokeDevice } from "../src/owner-client";
import { ownerTarget } from "./owner-env";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { server: { type: "string" } },
});
const [command = "list", deviceId] = positionals;
const usage = "Usage: devices [list | revoke <deviceId>] [--server http://localhost:8787]";
const { server, ownerSecret } = ownerTarget(values.server);
const when = (ms: number | null) => (ms === null ? "never" : new Date(ms).toLocaleString());

try {
  if (command === "list" && positionals.length <= 1) {
    const devices = await listDevices(server, ownerSecret);
    if (devices.length === 0) console.log("No paired devices.");
    for (const d of devices) {
      const seen = d.connected > 0 ? "connected now" : `last seen ${when(d.lastSeenAt)}`;
      console.log(`${d.deviceId}  ${d.name}  paired ${when(d.pairedAt)}  ${seen}`);
    }
  } else if (command === "revoke" && deviceId !== undefined && positionals.length === 2) {
    await revokeDevice(server, ownerSecret, deviceId);
    console.log(`Revoked ${deviceId}. Its socket is closed; it must pair again.`);
  } else {
    console.error(usage);
    process.exit(1);
  }
} catch (error) {
  console.error(`devices: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
