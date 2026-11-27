// The GitHub App manifest flow behind `github:app-setup`: a local page sends the owner to GitHub
// with the manifest, GitHub redirects back with a code, the code becomes the app's id, key and
// webhook secret, and once the owner installs the app on the repository its installation id is
// read back. Nothing here prints a secret.
import { createPrivateKey, type KeyObject, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { appJwt, GitHubError, GitHubSourceControl, type HttpFetch } from "./github";

/**
 * Everything github.ts does, and no more. Contents write: push the fix branch, squash-merge the PR
 * and delete its branch; it also covers listing branches. Pull requests write: open the draft, read
 * it, mark it ready, comment on it and close it. Metadata read is required of every app.
 */
export const APP_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  metadata: "read",
} as const;

export const DEFAULT_SETUP_PORT = 8797;

/** GitHub app names are unique across GitHub and at most 34 characters. */
export function appName(owner: string): string {
  return `oncall-hud-${owner}`.slice(0, 34);
}

export function appManifest(repo: string, baseUrl: string) {
  const [owner = ""] = repo.split("/");
  return {
    name: appName(owner),
    url: `https://github.com/${repo}`,
    description: `OnCall HUD: opens Draft PRs with fixes for ${repo} and merges them when the on-call engineer accepts.`,
    public: false,
    redirect_url: `${baseUrl}/created`,
    setup_url: `${baseUrl}/installed`,
    default_permissions: APP_PERMISSIONS,
    default_events: [],
  };
}

export function registrationUrl(
  webUrl: string,
  owner: { login: string; type: "User" | "Organization" },
  state: string,
): string {
  const path =
    owner.type === "Organization"
      ? `/organizations/${encodeURIComponent(owner.login)}/settings/apps/new`
      : "/settings/apps/new";
  return `${webUrl}${path}?state=${state}`;
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:40em;margin:3em auto;padding:0 1em}button{font:inherit;padding:.5em 1em}</style>
</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}

export function registrationPage(action: string, manifest: unknown, repo: string): string {
  return page(
    "Create the OnCall HUD GitHub App",
    `<p>GitHub will ask you to confirm the app's name. It gets Contents and Pull requests write access, and only on the repositories you install it on. You will install it on <b>${escapeHtml(repo)}</b> next.</p>
<form action="${escapeHtml(action)}" method="post">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<button type="submit">Create the app on GitHub</button>
</form>`,
  );
}

const OwnerSchema = z.object({ login: z.string(), type: z.enum(["User", "Organization"]) });
const ConversionSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string().min(1),
  pem: z.string().min(1),
  webhook_secret: z.string().nullish(),
});
const AppSchema = z.object({ slug: z.string().min(1) });
const InstallationSchema = z.object({
  id: z.number().int().positive(),
  permissions: z.record(z.string(), z.string()),
});

export interface ExistingApp {
  appId?: string;
  privateKeyFile?: string;
}

export interface AppSetupOptions {
  /** owner/name */
  repo: string;
  /** 0 picks a free port. */
  port: number;
  existing: ExistingApp;
  /** Where the private key file is written, outside any git checkout. */
  keyDir: string;
  /** Writes KEY=value lines to .env. */
  saveEnv: (values: Record<string, string>) => void;
  print: (line: string) => void;
  fetch?: HttpFetch;
  apiUrl?: string;
  webUrl?: string;
  pollMs?: number;
  installTimeoutMs?: number;
  /** Called with the local page's address once it listens. */
  onListening?: (url: string) => void;
}

export interface AppSetupResult {
  appId: string;
  installationId: string;
  privateKeyFile: string;
}

interface App {
  appId: string;
  slug: string;
  privateKey: KeyObject;
  privateKeyFile: string;
}

function lacking(granted: Record<string, string>): string[] {
  return Object.entries(APP_PERMISSIONS)
    .filter(([name, level]) => {
      const has = granted[name];
      return has !== level && !(level === "read" && has === "write");
    })
    .map(([name, level]) => `${name}: ${level}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function runAppSetup(options: AppSetupOptions): Promise<AppSetupResult> {
  const fetcher: HttpFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const apiUrl = options.apiUrl ?? "https://api.github.com";
  const webUrl = options.webUrl ?? "https://github.com";
  const { repo, print } = options;
  const [owner = ""] = repo.split("/");

  async function call(
    method: string,
    path: string,
    action: string,
    bearer?: string,
  ): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await fetcher(`${apiUrl}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "oncall-hud",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GitHubError(`Could not reach GitHub to ${action}: ${reason}`, 0);
    }
    const text = await response.text();
    const body: unknown = text ? JSON.parse(text) : null;
    return { status: response.status, body };
  }

  function refused(action: string, reply: { status: number; body: unknown }): GitHubError {
    const message = z.object({ message: z.string() }).safeParse(reply.body);
    const why = message.success ? `: ${message.data.message}` : "";
    return new GitHubError(`GitHub refused to ${action} (${reply.status})${why}`, reply.status);
  }

  const state = randomBytes(16).toString("hex");
  const code = deferred<string>();
  // The install link, once the code became an app; the /created page waits for it.
  const installLink = deferred<string>();
  installLink.promise.catch(() => undefined);
  let registration: string | null = null;
  let baseUrl = "";

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, html: string) => {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    };
    const host = req.headers.host ?? "";
    const port = (server.address() as AddressInfo).port;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      send(403, page("Refused", "<p>This page answers only on 127.0.0.1.</p>"));
      return;
    }
    const url = new URL(req.url ?? "/", baseUrl);
    if (req.method !== "GET") {
      send(405, page("Refused", "<p>Only GET.</p>"));
      return;
    }
    if (url.pathname === "/") {
      if (registration) {
        send(200, registrationPage(registration, appManifest(repo, baseUrl), repo));
      } else {
        send(200, page("Nothing to create", "<p>The app exists. Return to the terminal.</p>"));
      }
      return;
    }
    if (url.pathname === "/created") {
      if (url.searchParams.get("state") !== state || !url.searchParams.get("code")) {
        send(400, page("Refused", "<p>This link did not come from this setup run.</p>"));
        return;
      }
      code.resolve(String(url.searchParams.get("code")));
      installLink.promise.then(
        (link) =>
          send(
            200,
            page(
              "App created",
              `<p>One step left: install it on <b>${escapeHtml(repo)}</b>. Choose "Only select repositories" and pick that repository.</p><p><a href="${escapeHtml(link)}">Install the app</a></p>`,
            ),
          ),
        (error: unknown) =>
          send(
            500,
            page("Setup failed", `<p>${escapeHtml(String(error))}</p><p>See the terminal.</p>`),
          ),
      );
      return;
    }
    if (url.pathname === "/installed") {
      send(200, page("Installed", "<p>Return to the terminal.</p>"));
      return;
    }
    send(404, page("Not found", ""));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  options.onListening?.(baseUrl);

  try {
    let app: App;
    const { appId, privateKeyFile } = options.existing;
    if (appId && privateKeyFile) {
      const privateKey = createPrivateKey(readFileSync(privateKeyFile, "utf8"));
      const reply = await call(
        "GET",
        "/app",
        "read the app",
        appJwt(appId, privateKey, Date.now()),
      );
      if (reply.status !== 200) throw refused(`read app ${appId}`, reply);
      const known = AppSchema.parse(reply.body);
      print(`Using the app ${known.slug} (id ${appId}) already in .env.`);
      app = { appId, slug: known.slug, privateKey, privateKeyFile };
    } else {
      const ownerReply = await call(
        "GET",
        `/users/${encodeURIComponent(owner)}`,
        "look up the owner",
      );
      if (ownerReply.status !== 200) throw refused(`look up ${owner}`, ownerReply);
      registration = registrationUrl(webUrl, OwnerSchema.parse(ownerReply.body), state);
      print(`Open ${baseUrl}/ in your browser and press "Create the app on GitHub".`);
      const conversion = await call(
        "POST",
        `/app-manifests/${encodeURIComponent(await code.promise)}/conversions`,
        "create the app from the manifest",
      );
      if (conversion.status !== 201) throw refused("create the app from the manifest", conversion);
      const created = ConversionSchema.parse(conversion.body);
      mkdirSync(options.keyDir, { recursive: true, mode: 0o700 });
      const file = join(options.keyDir, `${created.slug}.private-key.pem`);
      writeFileSync(file, created.pem, { mode: 0o600 });
      chmodSync(file, 0o600);
      const id = String(created.id);
      options.saveEnv({
        GITHUB_APP_ID: id,
        GITHUB_APP_PRIVATE_KEY_FILE: file,
        ...(created.webhook_secret ? { GITHUB_APP_WEBHOOK_SECRET: created.webhook_secret } : {}),
      });
      print(
        `Created the app ${created.slug} (id ${id}); its private key is in ${file} (mode 600).`,
      );
      app = {
        appId: id,
        slug: created.slug,
        privateKey: createPrivateKey(created.pem),
        privateKeyFile: file,
      };
    }
    registration = null;
    const installUrl = `${webUrl}/apps/${app.slug}/installations/new`;
    installLink.resolve(installUrl);

    print(
      `Last step: install the app on ${repo}. Open ${installUrl}, choose "Only select repositories", pick ${repo} and press Install. Waiting for it...`,
    );
    const installationId = await waitForInstallation(app, installUrl);
    options.saveEnv({ GITHUB_APP_INSTALLATION_ID: installationId });
    print(`Installed: GITHUB_APP_INSTALLATION_ID=${installationId} is in .env.`);

    const github = new GitHubSourceControl({
      repo,
      auth: { appId: app.appId, privateKey: app.privateKey, installationId },
      acceptMode: "merge",
      fetch: fetcher,
      apiUrl,
    });
    const branches = await github.listBranches();
    print(
      `Checked: an installation token for ${repo} lists its ${branches.length} branch(es). The server now uses the app.`,
    );
    return { appId: app.appId, installationId, privateKeyFile: app.privateKeyFile };
  } catch (error) {
    installLink.reject(error);
    throw error;
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }

  async function waitForInstallation(app: App, installUrl: string): Promise<string> {
    const deadline = Date.now() + (options.installTimeoutMs ?? 15 * 60_000);
    let warned = "";
    for (;;) {
      const reply = await call(
        "GET",
        `/repos/${repo}/installation`,
        "find the installation",
        appJwt(app.appId, app.privateKey, Date.now()),
      );
      if (reply.status === 200) {
        const installation = InstallationSchema.parse(reply.body);
        const missing = lacking(installation.permissions);
        if (missing.length === 0) return String(installation.id);
        const note = `The installation lacks ${missing.join(", ")}. Accept the app's requested permissions on ${webUrl}/settings/installations/${installation.id}.`;
        if (note !== warned) print(note);
        warned = note;
      } else if (reply.status !== 404) {
        throw refused(`find the installation on ${repo}`, reply);
      }
      if (Date.now() > deadline) {
        throw new Error(
          `The app is not installed on ${repo} yet. Install it from ${installUrl} and run github:app-setup again; it picks up where it stopped.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 3_000));
    }
  }
}
