import { readFileSync } from "node:fs";
import { FIXTURE_PATH, signSentryBody } from "../src/sentry";

const secret = process.env.SENTRY_WEBHOOK_SECRET;
if (!secret) {
  console.error("SENTRY_WEBHOOK_SECRET is required to sign the fixture.");
  process.exit(1);
}
const serverUrl = process.argv[2] ?? `http://localhost:${process.env.PORT ?? 8787}`;
const body = readFileSync(FIXTURE_PATH, "utf8");

const response = await fetch(new URL("/webhooks/sentry", serverUrl), {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Sentry-Hook-Resource": "event_alert",
    "Sentry-Hook-Timestamp": String(Math.floor(Date.now() / 1000)),
    "Sentry-Hook-Signature": signSentryBody(body, secret),
  },
  body,
});
console.log(response.status, await response.text());
