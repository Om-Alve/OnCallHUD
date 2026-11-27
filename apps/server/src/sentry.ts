import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { AlertFacts, StackFrame } from "@oncall-hud/protocol/v2";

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

const FrameSchema = z.object({
  filename: z.string().nullish(),
  abs_path: z.string().nullish(),
  function: z.string().nullish(),
  lineno: z.number().int().nullish(),
  in_app: z.boolean().nullish(),
});

// The last exception value is the one that was thrown; its frames run outermost to innermost.
const ExceptionSchema = z.object({
  values: z.array(z.object({ stacktrace: z.object({ frames: z.array(FrameSchema) }).nullish() })),
});

function toStack(exception: z.infer<typeof ExceptionSchema> | null | undefined): StackFrame[] {
  const frames = exception?.values.at(-1)?.stacktrace?.frames ?? [];
  return frames
    .flatMap((frame) => {
      const file = frame.filename ?? frame.abs_path;
      if (!file || frame.lineno == null) return [];
      return [
        {
          file,
          line: frame.lineno,
          function: frame.function ?? "<anonymous>",
          inApp: frame.in_app === true,
        },
      ];
    })
    .reverse();
}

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
      environment: z.string().nullish().catch(undefined),
      release: z.string().nullish().catch(undefined),
      // Absent or unparsable leaves the post-mortem without a first-seen time.
      datetime: z.iso.datetime({ offset: true }).nullish().catch(undefined),
      // Optional so an alert without usable frames still opens an incident.
      exception: ExceptionSchema.nullish().catch(undefined),
    }),
  }),
});

export type ParsedAlert = { ok: true; alert: AlertFacts } | { ok: false; error: string };

export function parseSentryEventAlert(body: unknown): ParsedAlert {
  const result = EventAlertSchema.safeParse(body);
  if (!result.success) return { ok: false, error: z.prettifyError(result.error) };
  const { event } = result.data.data;
  const stack = toStack(event.exception);
  return {
    ok: true,
    alert: {
      issueId: event.issue_id,
      service: PROJECT_FROM_EVENT_URL.exec(event.url)?.[1] ?? "unknown",
      title: event.title,
      culprit: event.culprit ?? "",
      issueUrl: event.web_url.replace(/events\/[^/]+\/?$/, ""),
      level: event.level,
      ...(event.environment ? { environment: event.environment } : {}),
      ...(event.release ? { release: event.release } : {}),
      ...(event.datetime ? { firstSeenAt: Date.parse(event.datetime) } : {}),
      ...(stack.length > 0 ? { stack } : {}),
    },
  };
}

export function loadFixtureAlert(): AlertFacts {
  const parsed = parseSentryEventAlert(JSON.parse(readFileSync(FIXTURE_PATH, "utf8")));
  if (!parsed.ok) throw new Error(`Sentry fixture does not parse: ${parsed.error}`);
  return parsed.alert;
}
