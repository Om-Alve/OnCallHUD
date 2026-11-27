import { z } from "zod";
import { DeviceIdentitySchema } from "./incident";

// A paired device presents its own token. A browser WebSocket cannot set headers, so on /ws/hud it
// travels as a second WebSocket subprotocol; the server answers with HUD_SUBPROTOCOL alone and
// never echoes the token. HTTP requests carry it as `Authorization: Bearer <token>`.

export const HUD_SUBPROTOCOL = "oncall-hud";
const TOKEN_PREFIX = "oncall-hud-token.";

/** Letters, digits, "-" and "_": valid in a subprotocol and a header without escaping. Device
 * tokens and the owner secret both match it. */
export const SECRET_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

/** The subprotocols a client offers: the protocol name, then the token. */
export function hudSocketProtocols(token: string): string[] {
  return [HUD_SUBPROTOCOL, `${TOKEN_PREFIX}${token}`];
}

/** The token offered in a Sec-WebSocket-Protocol header, or undefined. */
export function tokenFromProtocols(header: string | undefined): string | undefined {
  const offered = (header ?? "").split(",").map((entry) => entry.trim());
  const entry = offered.find((p) => p.startsWith(TOKEN_PREFIX));
  return entry?.slice(TOKEN_PREFIX.length);
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

/** The token in an Authorization header, or undefined. */
export function tokenFromAuthorization(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return match?.[1];
}

/** Why /ws/hud or /api refused a request: the body of every 401 there. */
export const AuthRefusalSchema = z.enum(["missing_token", "unknown_device", "device_revoked"]);
export type AuthRefusal = z.infer<typeof AuthRefusalSchema>;

/** The close code the server sends on the sockets of a device the owner revokes. */
export const DEVICE_REVOKED_CLOSE_CODE = 4401;

// --- Pairing -------------------------------------------------------------------------------
//
// A device without a token asks for a code (POST /pair/start) and shows it. The owner approves the
// code with the owner secret. The device then collects its token (POST /pair/claim) with the
// pairing id it got from /pair/start, which only it knows: the code alone, read off the lens or a
// screenshot, cannot collect anything.

export const PAIR_START_PATH = "/pair/start";
export const PAIR_CLAIM_PATH = "/pair/claim";

/** Upper case letters and digits without 0 O 1 I L U, which read or type alike. */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;

/** "K7QM4XHT" as "K7QM-4XHT". */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** A code as someone typed it: any case, with or without the dash or spaces. Undefined when it
 * cannot be a code. */
export function parsePairingCode(typed: string): string | undefined {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== PAIRING_CODE_LENGTH) return undefined;
  return [...code].every((c) => PAIRING_CODE_ALPHABET.includes(c)) ? code : undefined;
}

const PairingIdSchema = z.string().regex(SECRET_PATTERN);

export const PairStartAnswerSchema = z.object({
  /** The secret that collects the token; never shown. */
  pairingId: PairingIdSchema,
  code: z.string().length(PAIRING_CODE_LENGTH),
  /** Relative, so the device's clock does not matter. */
  expiresInMs: z.number().int().positive(),
  /** How often to ask /pair/claim. */
  pollMs: z.number().int().positive(),
});
export type PairStartAnswer = z.infer<typeof PairStartAnswerSchema>;

export const PairClaimRequestSchema = z.object({ pairingId: PairingIdSchema });

export const PairClaimAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), expiresInMs: z.number().int().nonnegative() }),
  z.object({
    status: z.literal("approved"),
    token: z.string().regex(SECRET_PATTERN),
    device: DeviceIdentitySchema,
  }),
  /** Expired, already collected or never issued: the device starts again. */
  z.object({ status: z.literal("expired") }),
]);
export type PairClaimAnswer = z.infer<typeof PairClaimAnswerSchema>;

/** GET /api/device: who the presented token belongs to. */
export const DeviceAnswerSchema = z.object({ device: DeviceIdentitySchema });

/** The device names the owner may give: what Slack, Notion and GitHub will print. */
export const DeviceNameSchema = z
  .string()
  .trim()
  .min(1, "the name is empty")
  .max(40, "the name is longer than 40 characters")
  .regex(/^[^\p{Cc}<>@`*_~|]+$/u, "the name may not hold control characters or < > @ ` * _ ~ |");
