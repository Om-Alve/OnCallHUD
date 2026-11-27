import { z } from "zod";
import { PcmBase64Schema, VOICE_SAMPLE_RATE } from "../messages";
import {
  ClosedStageSchema,
  DeviceIdentitySchema,
  IncidentIdSchema,
  IncidentSchema,
  ShaSchema,
} from "./incident";
import type { IncidentEvent } from "./transition";

/** A closed incident: what the lens needs for its closed card and for the recent list. */
export const RecentIncidentSchema = z.strictObject({
  incidentId: IncidentIdSchema,
  service: z.string(),
  stage: ClosedStageSchema,
});
export type RecentIncident = z.infer<typeof RecentIncidentSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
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
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type BoardMessage = Extract<ServerMessage, { type: "BOARD" }>;

const incidentId = IncidentIdSchema;
/** Set by the pairing step; absent until then. */
const device = DeviceIdentitySchema.optional();

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SYNC") }),
  z.object({
    type: z.literal("ACCEPT"),
    incidentId,
    /** Which proposal: the fix, the revert of the blamed commit, or the rollback of a merge. */
    proposal: z.enum(["fix", "revert", "rollback"]),
    /** The PR head the lens showed; the server refuses if the proposal has moved on. */
    headSha: ShaSchema,
    device,
  }),
  z.object({ type: z.literal("UNDO_ACCEPT"), incidentId, device }),
  z.object({ type: z.literal("REJECT"), incidentId, device }),
  z.object({ type: z.literal("TWEAK_TEXT"), incidentId, instruction: z.string().min(1), device }),
  z.object({
    type: z.literal("VOICE_TWEAK"),
    incidentId,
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

/** The commands that become one incident event; VOICE_TWEAK becomes one after transcription. */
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
      return { type: "revise_requested", instruction: command.instruction, via: "text" };
    case "RUNBOOK_STEP_CHECK":
      return {
        type: "runbook_step_checked",
        stepIndex: command.stepIndex,
        checked: command.checked,
      };
  }
}
