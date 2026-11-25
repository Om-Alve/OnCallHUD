import { z } from "zod";
import { IncidentSchema } from "./incident";

const incidentId = z.string().min(1);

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
