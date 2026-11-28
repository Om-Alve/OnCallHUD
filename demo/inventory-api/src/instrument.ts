import * as Sentry from "@sentry/node";
import pkg from "../package.json" with { type: "json" };

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    release: `${pkg.name}@${pkg.version}`,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
    // Each crash must count toward the error rate; Dedupe would drop repeats of the same error.
    integrations: (defaults) => defaults.filter((integration) => integration.name !== "Dedupe"),
  });
}
