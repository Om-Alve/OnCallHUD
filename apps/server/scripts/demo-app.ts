// Starts the demo apps reporting to Sentry: demo/checkout-api on the first port of DEMO_APP_PORT
// (8781) and demo/inventory-api on the second (the first plus one). SENTRY_DSN holds their DSNs
// in the same order, separated by a comma. Nothing else is passed on from .env, so a crash
// target never sees the server's credentials.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [checkoutPort = "8781", inventoryPort = String(Number(checkoutPort) + 1)] = (
  process.env.DEMO_APP_PORT ?? ""
)
  .split(",")
  .filter((port) => port !== "");
const [checkoutDsn, inventoryDsn] = (process.env.SENTRY_DSN ?? "")
  .split(",")
  .map((dsn) => dsn.trim());
const apps = [
  { name: "checkout-api", port: checkoutPort, dsn: checkoutDsn },
  { name: "inventory-api", port: inventoryPort, dsn: inventoryDsn },
].map((app) => ({
  ...app,
  dir: fileURLToPath(new URL(`../../../demo/${app.name}/`, import.meta.url)),
}));

for (const app of apps) {
  if (!existsSync(`${app.dir}node_modules`)) {
    console.error(`Run \`npm ci\` in ${app.dir} first.`);
    process.exit(1);
  }
  if (!app.dsn) {
    console.error(`SENTRY_DSN has no DSN for ${app.name}: it will crash without reporting.`);
  }
}

const listening = new Set<string>();
const children: ChildProcess[] = apps.map((app) => {
  const child = spawn(process.execPath, ["--import", "./src/instrument.ts", "src/server.ts"], {
    cwd: app.dir,
    stdio: ["inherit", "pipe", "inherit"],
    env: {
      PATH: process.env.PATH,
      PORT: app.port,
      ...(app.dsn ? { SENTRY_DSN: app.dsn } : {}),
      ...(process.env.SENTRY_ENVIRONMENT
        ? { SENTRY_ENVIRONMENT: process.env.SENTRY_ENVIRONMENT }
        : {}),
    },
  });
  child.stdout.on("data", (chunk: Buffer) => {
    process.stdout.write(chunk);
    if (chunk.includes("listening on port")) listening.add(app.name);
    // Under the demo stack's pm2, which waits for this before it starts the server.
    if (listening.size === apps.length) process.send?.("ready");
  });
  // One app without the other is not the demo: when one exits, so does this and the other.
  child.on("exit", (code, signal) => {
    for (const other of children) if (other !== child) other.kill();
    process.exit(code ?? (signal ? 1 : 0));
  });
  return child;
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
  });
}
