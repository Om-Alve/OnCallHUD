import { z } from "zod";
import {
  ClosedStageSchema,
  DeviceIdentitySchema,
  IncidentIdSchema,
  IncidentSchema,
  ProposalKindSchema,
  ShaSchema,
  TweakSourceSchema,
} from "./incident";
import type { IncidentEvent } from "./transition";

/** Voice tweaks carry signed 16-bit little-endian mono PCM at this rate. */
export const VOICE_SAMPLE_RATE = 16000;
/** The plugin stops recording by itself here. */
export const VOICE_MAX_RECORDING_MS = 10_000;
/** The schema's cap, with headroom over the recording limit for a late stop. */
export const VOICE_MAX_PCM_BYTES = (VOICE_SAMPLE_RATE * 2 * 10_500) / 1000;
const VOICE_MAX_BASE64_CHARS = Math.ceil(VOICE_MAX_PCM_BYTES / 3) * 4;
/** The largest client frame: a VOICE_TWEAK at the cap plus its JSON envelope. */
export const CLIENT_FRAME_MAX_BYTES = VOICE_MAX_BASE64_CHARS + 1024;

/** Bytes a standard base64 string decodes to. */
function base64DecodedLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** Base64 of signed 16-bit PCM, at most 10.5 s at VOICE_SAMPLE_RATE. */
const PcmBase64Schema = z
  .string()
  .max(VOICE_MAX_BASE64_CHARS, "pcmBase64 is longer than 10.5 s of audio")
  .regex(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
    "pcmBase64 is not base64",
  )
  .refine((value) => base64DecodedLength(value) % 2 === 0, "pcmBase64 is not whole 16-bit samples");

/** The client's number for one recording, echoed in its TRANSCRIPT so a late answer to a take the
 * wearer dropped is not shown as the answer to the next one. */
const VoiceTakeSchema = z.number().int().nonnegative();

/** A closed incident: what the lens needs for its closed card and for the recent list. */
export const RecentIncidentSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  service: z.string(),
  stage: ClosedStageSchema,
});
export type RecentIncident = z.infer<typeof RecentIncidentSchema>;

const ServerMessageSchema = z.discriminatedUnion("type", [
  /**
   * The whole board, sent to every client on connect, on SYNC and after every change to any
   * incident. With no open incidents it is the standby status.
   */
  z.object({
    type: z.literal("BOARD"),
    /** The server's clock when it built the message, so a client can compare server timestamps. */
    serverTime: z.number(),
    services: z.array(z.string()),
    agents: z.object({
      running: z.number().int().nonnegative(),
      max: z.number().int().positive(),
    }),
    /** Every open incident, in inbox order (compareInbox); closed ones are in `recent`. */
    incidents: z.array(IncidentSchema),
    /** The latest closed incidents, newest first. */
    recent: z.array(RecentIncidentSchema),
  }),
  z.object({
    type: z.literal("ERROR"),
    code: z.string(),
    message: z.string(),
    /** The incident the refused command named. */
    incidentId: IncidentIdSchema.optional(),
  }),
  /**
   * What the server heard in a VOICE_TWEAK, sent only to the socket that asked. Nothing is revised
   * yet: the wearer reads it and sends it back as a TWEAK_TEXT, records again, or drops it.
   */
  z.object({
    type: z.literal("TRANSCRIPT"),
    incidentId: IncidentIdSchema,
    take: VoiceTakeSchema,
    transcript: z.string().min(1),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type BoardMessage = Extract<ServerMessage, { type: "BOARD" }>;

const incidentId = IncidentIdSchema;
/** Stamped by the server from the socket's device token; whatever the client puts here is
 * replaced. */
const device = DeviceIdentitySchema.optional();

const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SYNC") }),
  z.object({
    type: z.literal("ACCEPT"),
    incidentId,
    /** Which proposal: the fix, the revert of the blamed commit, or the rollback of a merge. */
    proposal: ProposalKindSchema,
    /** The PR head the lens showed; the server refuses if the proposal has moved on. */
    headSha: ShaSchema,
    device,
  }),
  z.object({ type: z.literal("UNDO_ACCEPT"), incidentId, device }),
  z.object({ type: z.literal("REJECT"), incidentId, device }),
  z.object({
    type: z.literal("TWEAK_TEXT"),
    incidentId,
    instruction: z.string().min(1),
    /** "voice" for a transcript the wearer confirmed; absent means typed. */
    via: TweakSourceSchema.optional(),
    device,
  }),
  /** Asks what a recording says. The answer is a TRANSCRIPT or an ERROR, never a revision. */
  z.object({
    type: z.literal("VOICE_TWEAK"),
    incidentId,
    take: VoiceTakeSchema,
    sampleRate: z.literal(VOICE_SAMPLE_RATE),
    pcmBase64: PcmBase64Schema,
    device,
  }),
  z.object({
    type: z.literal("RUNBOOK_STEP_CHECK"),
    incidentId,
    stepIndex: z.number().int().nonnegative(),
    checked: z.boolean(),
    device,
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

/** The commands that become one incident event; VOICE_TWEAK only asks for a transcript. */
export type IncidentCommand = Exclude<ClientMessage, { type: "SYNC" | "VOICE_TWEAK" }>;

/** The event a command asks for, stamped with the server's clock. */
export function commandEvent(command: IncidentCommand, at: number): IncidentEvent {
  const by = command.device === undefined ? {} : { by: command.device };
  switch (command.type) {
    case "ACCEPT":
      return { type: "accept", proposal: command.proposal, headSha: command.headSha, at, ...by };
    case "UNDO_ACCEPT":
      return { type: "undo" };
    case "REJECT":
      return { type: "reject", at, ...by };
    case "TWEAK_TEXT":
      return {
        type: "revise_requested",
        instruction: command.instruction,
        via: command.via ?? "text",
      };
    case "RUNBOOK_STEP_CHECK":
      return {
        type: "runbook_step_checked",
        stepIndex: command.stepIndex,
        checked: command.checked,
      };
  }
}
