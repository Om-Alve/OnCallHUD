import {
  bearer,
  PAIR_CLAIM_PATH,
  PAIR_START_PATH,
  PairClaimAnswerSchema,
  PairStartAnswerSchema,
} from "@oncall-hud/protocol";

// The owner's side of pairing against a real server, as the rig uses it: the same routes the
// owner page and `pnpm --filter @oncall-hud/server pair` call, with OWNER_SECRET.

export interface ListedDevice {
  deviceId: string;
  name: string;
  connected: number;
}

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
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${json.error ?? ""}`);
  return json;
}

export async function approveCode(
  server: string,
  ownerSecret: string,
  code: string,
  name: string,
): Promise<void> {
  await ownerCall(server, ownerSecret, "POST", "/owner/api/pairings/approve", { code, name });
}

export async function listDevices(server: string, ownerSecret: string): Promise<ListedDevice[]> {
  return (
    (await ownerCall(server, ownerSecret, "GET", "/owner/api/devices")) as {
      devices: ListedDevice[];
    }
  ).devices;
}

export async function revokeDevices(
  server: string,
  ownerSecret: string,
  name: string,
): Promise<void> {
  for (const device of await listDevices(server, ownerSecret)) {
    if (device.name !== name) continue;
    await ownerCall(server, ownerSecret, "POST", `/owner/api/devices/${device.deviceId}/revoke`);
  }
}

/** A token for a client without a lens (the rig itself), through the pairing routes. */
export async function pairDevice(
  server: string,
  ownerSecret: string,
  name: string,
): Promise<string> {
  const started = await fetch(new URL(PAIR_START_PATH, server), { method: "POST" });
  if (!started.ok) throw new Error(`${PAIR_START_PATH} answered ${started.status}`);
  const { pairingId, code } = PairStartAnswerSchema.parse(await started.json());
  await approveCode(server, ownerSecret, code, name);
  const claimed = await fetch(new URL(PAIR_CLAIM_PATH, server), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pairingId }),
  });
  const answer = PairClaimAnswerSchema.parse(await claimed.json());
  if (answer.status !== "approved") throw new Error(`the rig's pairing came back ${answer.status}`);
  return answer.token;
}

/** The code on the newest pairing page, as the instructions line spells it ("K7QM-4XHT"). */
export function codeOnPage(texts: string[]): string | undefined {
  for (const text of texts) {
    const match = / pair ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text);
    if (match) return match[1];
  }
  return undefined;
}
