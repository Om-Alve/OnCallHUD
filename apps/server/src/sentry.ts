import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Alert } from "./ports";

export const FIXTURE_PATH = new URL("../fixtures/sentry-event-alert.json", import.meta.url);

export function signSentryBody(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function verifySentrySignature(
  rawBody: string,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signSentryBody(rawBody, secret));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

// The event's API url is the only place an event_alert names its project: /projects/{org}/{project}/events/{id}/
const PROJECT_FROM_EVENT_URL = /\/projects\/[^/]+\/([^/]+)\/events\//;

const EventAlertSchema = z.object({
  action: z.literal("triggered"),
  data: z.object({
    event: z.object({
      issue_id: z.string().min(1),
      title: z.string().min(1),
      culprit: z.string().nullish(),
      level: z.enum(["fatal", "error", "warning", "info", "debug"]),
      url: z.string().regex(PROJECT_FROM_EVENT_URL, "event url does not name a project"),
      web_url: z.string().min(1),
    }),
  }),
});

export type ParsedAlert = { ok: true; alert: Alert } | { ok: false; error: string };

export function parseSentryEventAlert(body: unknown): ParsedAlert {
  const result = EventAlertSchema.safeParse(body);
  if (!result.success) return { ok: false, error: z.prettifyError(result.error) };
  const { event } = result.data.data;
  return {
    ok: true,
    alert: {
      issueId: event.issue_id,
      service: PROJECT_FROM_EVENT_URL.exec(event.url)?.[1] ?? "unknown",
      title: event.title,
      culprit: event.culprit ?? "",
      issueUrl: event.web_url.replace(/events\/[^/]+\/?$/, ""),
      level: event.level,
    },
  };
}

export function loadFixtureAlert(): Alert {
  const parsed = parseSentryEventAlert(JSON.parse(readFileSync(FIXTURE_PATH, "utf8")));
  if (!parsed.ok) throw new Error(`Sentry fixture does not parse: ${parsed.error}`);
  return parsed.alert;
}
