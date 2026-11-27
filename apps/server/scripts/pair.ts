// Approves the pairing code a pair of glasses shows, as the owner.
// Usage: pnpm --filter @oncall-hud/server pair K7QM-4XHT --name "Rahul's G2" [--server <url>]
import { parseArgs } from "node:util";
import { approvePairing } from "../src/owner-client";
import { ownerTarget } from "./owner-env";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { name: { type: "string" }, server: { type: "string" } },
});
const code = positionals[0];
if (code === undefined || positionals.length !== 1 || values.name === undefined) {
  console.error('Usage: pair <code> --name "Rahul\'s G2" [--server http://localhost:8787]');
  process.exit(1);
}
const { server, ownerSecret } = ownerTarget(values.server);
try {
  const approved = await approvePairing(server, ownerSecret, code, values.name);
  console.log(
    `Approved ${approved.code} as ${approved.name}. The glasses collect their token and connect within a few seconds.`,
  );
} catch (error) {
  console.error(`pair: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
