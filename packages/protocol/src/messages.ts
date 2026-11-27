import { z } from "zod";
import { IncidentSchema } from "./incident";

const incidentId = z.string().min(1);

/** Voice tweaks carry signed 16-bit little-endian mono PCM at this rate. */
export const VOICE_SAMPLE_RATE = 16000;
/** The plugin stops recording by itself here. */
export const VOICE_MAX_RECORDING_MS = 10_000;
/** The schema's cap, with headroom over the recording limit for a late stop. */
export const VOICE_MAX_PCM_BYTES = (VOICE_SAMPLE_RATE * 2 * 10_500) / 1000;
export const VOICE_MAX_BASE64_CHARS = Math.ceil(VOICE_MAX_PCM_BYTES / 3) * 4;
/** The largest client frame: a VOICE_TWEAK at the cap plus its JSON envelope. */
export const CLIENT_FRAME_MAX_BYTES = VOICE_MAX_BASE64_CHARS + 1024;

/** Bytes a standard base64 string decodes to. */
export function base64DecodedLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** Base64 of signed 16-bit PCM, at most 10.5 s at VOICE_SAMPLE_RATE. */
export const PcmBase64Schema = z
  .string()
  .max(VOICE_MAX_BASE64_CHARS, "pcmBase64 is longer than 10.5 s of audio")
  .regex(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
    "pcmBase64 is not base64",
  )
  .refine((value) => base64DecodedLength(value) % 2 === 0, "pcmBase64 is not whole 16-bit samples");

export const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("STANDBY"),
    serverTime: z.number(),
    services: z.array(z.string()),
    recent: z.array(
      z.object({
        incidentId,
        service: z.string(),
        outcome: z.enum(["resolved", "escalated", "failed"]),
        closedAt: z.number(),
      }),
    ),
  }),
  z.object({
    type: z.literal("INCIDENT_UPDATE"),
    /** The server's clock when it built the message, so a client can compare server timestamps. */
    serverTime: z.number(),
    incident: IncidentSchema,
  }),
  z.object({ type: z.literal("ERROR"), code: z.string(), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SYNC") }),
  z.object({ type: z.literal("ACCEPT_FIX"), incidentId }),
  z.object({ type: z.literal("UNDO_ACCEPT"), incidentId }),
  z.object({ type: z.literal("REJECT_FIX"), incidentId }),
  z.object({ type: z.literal("TWEAK_TEXT"), incidentId, instruction: z.string().min(1) }),
  z.object({
    type: z.literal("VOICE_TWEAK"),
    incidentId,
    sampleRate: z.literal(VOICE_SAMPLE_RATE),
    pcmBase64: PcmBase64Schema,
  }),
  z.object({
    type: z.literal("RUNBOOK_STEP_CHECK"),
    incidentId,
    stepIndex: z.number().int().nonnegative(),
    checked: z.boolean(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export type ParseResult<T> = { ok: true; message: T } | { ok: false; error: string };

function parseWith<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const result = schema.safeParse(input);
  return result.success
    ? { ok: true, message: result.data }
    : { ok: false, error: z.prettifyError(result.error) };
}

export function parseServerMessage(input: unknown): ParseResult<ServerMessage> {
  return parseWith(ServerMessageSchema, input);
}

export function parseClientMessage(input: unknown): ParseResult<ClientMessage> {
  return parseWith(ClientMessageSchema, input);
}
