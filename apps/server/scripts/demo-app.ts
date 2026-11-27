// Starts demo/checkout-api on DEMO_APP_PORT (8781) reporting to Sentry. Only SENTRY_DSN is passed
// on from .env, so the crash target never sees the server's credentials.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("../../../demo/checkout-api/", import.meta.url));
const port = process.env.DEMO_APP_PORT ?? "8781";
const dsn = process.env.SENTRY_DSN;

if (!existsSync(`${appDir}node_modules`)) {
  console.error(`Run \`npm ci\` in ${appDir} first.`);
  process.exit(1);
}
if (!dsn) console.error("SENTRY_DSN is not set: the demo app will crash without reporting.");

const child = spawn(process.execPath, ["--import", "./src/instrument.ts", "src/server.ts"], {
  cwd: appDir,
  stdio: ["inherit", "pipe", "inherit"],
  env: {
    PATH: process.env.PATH,
    PORT: port,
    ...(dsn ? { SENTRY_DSN: dsn } : {}),
    ...(process.env.SENTRY_ENVIRONMENT
      ? { SENTRY_ENVIRONMENT: process.env.SENTRY_ENVIRONMENT }
      : {}),
  },
});
child.stdout.on("data", (chunk: Buffer) => {
  process.stdout.write(chunk);
  // Under the demo stack's pm2, which waits for this before it starts the server.
  if (chunk.includes("listening on port")) process.send?.("ready");
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
