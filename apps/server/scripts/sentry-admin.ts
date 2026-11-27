// Owner-level Sentry calls for the setup and tunnel scripts. The integration's own token cannot
// manage integrations or alerts, so these borrow the login of the `sentry` CLI.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const INTEGRATION_NAME = "OnCall HUD";
// Sentry needs a webhook URL at creation; `pnpm demo:tunnel` replaces it with the tunnel URL.
export const PLACEHOLDER_WEBHOOK = "https://example.com/oncall-hud-placeholder/webhooks/sentry";
export const SENTRY_ORG = process.env.SENTRY_ORG || "none-w04";
const SENTRY_API = process.env.SENTRY_API_URL ?? "https://sentry.io";

function ownerToken(): string {
  if (process.env.SENTRY_OWNER_TOKEN) return process.env.SENTRY_OWNER_TOKEN;
  const local = join(homedir(), ".local/bin/sentry");
  const cli = existsSync(local) ? local : "sentry";
  // Without the SENTRY_* variables from .env the CLI answers with its own login, not ours.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("SENTRY_")),
  );
  const result = spawnSync(cli, ["auth", "token"], { encoding: "utf8", env });
  const token = result.stdout?.trim();
  if (result.status !== 0 || !token) {
    throw new Error(
      "No Sentry owner login: run `sentry auth login` or set SENTRY_OWNER_TOKEN, then rerun.",
    );
  }
  return token;
}

export class SentryAdminError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${method} ${path} -> ${status} ${body.slice(0, 500)}`);
    this.name = "SentryAdminError";
  }
}

export class SentryAdmin {
  private readonly token = ownerToken();

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${SENTRY_API}/api/0/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new SentryAdminError(method, path, response.status, text);
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

export interface SentryApp {
  slug: string;
  name: string;
  webhookUrl: string | null;
  scopes: string[];
  events: string[];
  isAlertable: boolean;
  clientId?: string;
  clientSecret?: string | null;
}

export async function findIntegration(admin: SentryAdmin, org: string): Promise<SentryApp | null> {
  const apps = await admin.request<SentryApp[]>("GET", `organizations/${org}/sentry-apps/`);
  return apps.find((app) => app.name === INTEGRATION_NAME) ?? null;
}
