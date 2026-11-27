// Opens a cloudflared quick tunnel to the server, points the "OnCall HUD" integration's webhook
// at it and keeps it open until interrupted. Each start gets a new random trycloudflare.com URL.
import { spawn } from "node:child_process";
import { findIntegration, INTEGRATION_NAME, SENTRY_ORG, SentryAdmin } from "./sentry-admin";

const port = process.env.PORT ?? "8787";
const cloudflared = process.env.CLOUDFLARED ?? "cloudflared";
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const URL_TIMEOUT_MS = 30_000;
const FIRST_PROBE_DELAY_MS = 8_000;

async function healthy(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

const tunnel = spawn(
  cloudflared,
  ["tunnel", "--no-autoupdate", "--url", `http://localhost:${port}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let closing = false;
function stop(code: number): void {
  closing = true;
  tunnel.kill("SIGTERM");
  process.exitCode = code;
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop(0));
tunnel.on("exit", (code, signal) => {
  if (!closing) console.error(`cloudflared exited (${code ?? signal}).`);
  process.exit(process.exitCode ?? 1);
});
tunnel.on("error", (error) => {
  console.error(`Could not start ${cloudflared}: ${error.message}`);
  process.exit(1);
});

const publicUrl = await new Promise<string>((resolve, reject) => {
  let output = "";
  const timer = setTimeout(
    () => reject(new Error(`cloudflared printed no URL within ${URL_TIMEOUT_MS / 1000} s`)),
    URL_TIMEOUT_MS,
  );
  const onData = (chunk: Buffer) => {
    output += chunk.toString();
    const match = URL_PATTERN.exec(output);
    if (match) {
      clearTimeout(timer);
      resolve(match[0]);
    }
  };
  tunnel.stdout.on("data", onData);
  tunnel.stderr.on("data", onData);
}).catch((error: Error) => {
  console.error(error.message);
  stop(1);
  return undefined;
});

if (publicUrl) {
  console.log(`Tunnel: ${publicUrl} -> http://localhost:${port}`);
  // Under the demo stack's pm2, this shows the URL as a metric of the tunnel, where demo:up and
  // the control panel read it.
  process.send?.({ type: "axm:monitor", data: { url: { value: publicUrl } } });
  const webhookUrl = `${publicUrl}/webhooks/sentry`;
  try {
    const admin = new SentryAdmin();
    const app = await findIntegration(admin, SENTRY_ORG);
    if (!app) throw new Error(`No "${INTEGRATION_NAME}" integration: run sentry:setup first.`);
    await admin.request("PUT", `sentry-apps/${app.slug}/`, { name: app.name, webhookUrl });
    console.log(`Sentry integration ${app.slug} now sends to ${webhookUrl}`);
  } catch (error) {
    console.error(
      `Could not update the integration webhook: ${error instanceof Error ? error.message : error}`,
    );
    stop(1);
  }
}

if (publicUrl && !closing) {
  if (!(await healthy(`http://localhost:${port}/healthz`))) {
    console.log(`The server is not up on port ${port} yet; the tunnel stays open for it.`);
  } else {
    // A fresh quick tunnel's hostname resolves only after a few seconds, and a lookup made
    // before then stays cached here as missing, so the first probe waits.
    await new Promise((resolve) => setTimeout(resolve, FIRST_PROBE_DELAY_MS));
    const deadline = Date.now() + URL_TIMEOUT_MS;
    while (!closing && Date.now() < deadline && !(await healthy(`${publicUrl}/healthz`))) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (await healthy(`${publicUrl}/healthz`)) {
      console.log("The server answers through the tunnel.");
      // pm2 waits for this before it calls the tunnel online.
      process.send?.("ready");
    } else {
      console.log("The server does not answer through the tunnel yet.");
    }
  }
  console.log("Press Ctrl-C to close the tunnel.");
}
