import * as Sentry from "@sentry/node";
import pkg from "../package.json" with { type: "json" };

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    release: `${pkg.name}@${pkg.version}`,
    environment: process.env.SENTRY_ENVIRONMENT || "production",
  });
}
