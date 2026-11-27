import {
  bearer,
  type DeviceIdentity,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
  PairClaimAnswerSchema,
  PairStartAnswerSchema,
} from "@oncall-hud/protocol";
import { z } from "zod";
import type { DeviceSummary } from "./devices";

// The owner's calls to a running server, as the pair and devices scripts make them. Every call
// sends OWNER_SECRET as a bearer header and throws with the server's own error line.

export type ListedDevice = DeviceSummary & { connected: number };

async function ownerCall(
  server: string,
  ownerSecret: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetch(new URL(path, server), {
    method,
    headers: {
      ...bearer(ownerSecret),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => ({}))) as { error?: unknown };
  if (!response.ok) {
    throw new Error(
      typeof json.error === "string" ? json.error : `the server answered ${response.status}`,
    );
  }
  return json;
}

export async function approvePairing(
  server: string,
  ownerSecret: string,
  code: string,
  name: string,
): Promise<{ code: string; name: string }> {
  const answer = await ownerCall(server, ownerSecret, "POST", "/owner/api/pairings/approve", {
    code,
    name,
  });
  return z.object({ approved: z.object({ code: z.string(), name: z.string() }) }).parse(answer)
    .approved;
}

const ListedDeviceSchema = z.object({
  deviceId: z.string(),
  name: z.string(),
  pairedAt: z.number(),
  lastSeenAt: z.number().nullable(),
  connected: z.number(),
});

export async function listDevices(server: string, ownerSecret: string): Promise<ListedDevice[]> {
  const answer = await ownerCall(server, ownerSecret, "GET", "/owner/api/devices");
  return z.object({ devices: z.array(ListedDeviceSchema) }).parse(answer).devices;
}

export async function revokeDevice(
  server: string,
  ownerSecret: string,
  deviceId: string,
): Promise<void> {
  await ownerCall(
    server,
    ownerSecret,
    "POST",
    `/owner/api/devices/${encodeURIComponent(deviceId)}/revoke`,
  );
}

/**
 * Pairs a client that has no lens, such as the demo control panel, the way the glasses pair: it
 * asks for a code, approves it with the owner secret and collects the token.
 */
export async function pairDevice(
  server: string,
  ownerSecret: string,
  name: string,
): Promise<{ token: string; device: DeviceIdentity }> {
  const started = await fetch(new URL(PAIR_START_PATH, server), { method: "POST" });
  if (!started.ok) throw new Error(`${PAIR_START_PATH} answered ${started.status}`);
  const { pairingId, code } = PairStartAnswerSchema.parse(await started.json());
  await approvePairing(server, ownerSecret, code, name);
  const claimed = await fetch(new URL(PAIR_CLAIM_PATH, server), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pairingId }),
  });
  const answer = PairClaimAnswerSchema.parse(await claimed.json());
  if (answer.status !== "approved") throw new Error(`the pairing came back ${answer.status}`);
  return { token: answer.token, device: answer.device };
}

/** Pairs a lensless client under `name`, revoking the devices an earlier run paired under it, so
 * a tool that pairs on every run leaves one device in the list. */
export async function pairReplacing(
  server: string,
  ownerSecret: string,
  name: string,
): Promise<{ token: string; device: DeviceIdentity }> {
  for (const device of await listDevices(server, ownerSecret)) {
    if (device.name === name) await revokeDevice(server, ownerSecret, device.deviceId);
  }
  return pairDevice(server, ownerSecret, name);
}
