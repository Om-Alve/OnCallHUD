import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().nonnegative().default(8787),
  SENTRY_WEBHOOK_SECRET: z
    .string({
      error: "SENTRY_WEBHOOK_SECRET is required. Copy .env.example to .env and set it.",
    })
    .min(1, "SENTRY_WEBHOOK_SECRET must not be empty."),
  FAKE_AGENT_STEP_MS: z.coerce.number().int().nonnegative().default(1500),
  SERVICES: z
    .string()
    .default("checkout-api,auth-api,worker")
    .transform((list) =>
      list
        .split(",")
        .map((service) => service.trim())
        .filter((service) => service.length > 0),
    ),
});

export interface Config {
  port: number;
  sentryWebhookSecret: string;
  fakeAgentStepMs: number;
  services: string[];
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid server config:\n${z.prettifyError(result.error)}`);
  }
  return {
    port: result.data.PORT,
    sentryWebhookSecret: result.data.SENTRY_WEBHOOK_SECRET,
    fakeAgentStepMs: result.data.FAKE_AGENT_STEP_MS,
    services: result.data.SERVICES,
  };
}
