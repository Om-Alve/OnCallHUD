import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HttpFetch } from "./github";
import {
  APP_PERMISSIONS,
  type AppSetupOptions,
  appManifest,
  appName,
  runAppSetup,
} from "./github-app-setup";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = String(privateKey.export({ type: "pkcs1", format: "pem" }));
const WEBHOOK_SECRET = "whsec-not-for-the-terminal";

function validJwt(authorization: string | null): boolean {
  const [header, payload, signature] = String(authorization).replace("Bearer ", "").split(".");
  return verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    publicKey,
    Buffer.from(String(signature), "base64url"),
  );
}

/** A fake GitHub: the owner lookup, the manifest conversion, the installation and a branch list. */
function fakeGitHub(input: { ownerType?: "User" | "Organization"; installedAfter?: number } = {}) {
  const calls: string[] = [];
  let installationLookups = 0;
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch: HttpFetch = async (url, init) => {
    const key = `${init.method} ${url.replace("https://api.github.com", "")}`;
    calls.push(key);
    const auth = new Headers(init.headers).get("Authorization");
    switch (key) {
      case "GET /users/acme":
        return reply(200, { login: "acme", type: input.ownerType ?? "User" });
      case "POST /app-manifests/c0de/conversions":
        return reply(201, {
          id: 1234,
          slug: "oncall-hud-acme",
          pem: PEM,
          webhook_secret: WEBHOOK_SECRET,
          client_secret: "client-secret-not-stored",
          html_url: "https://github.com/apps/oncall-hud-acme",
        });
      case "GET /app":
        return validJwt(auth) ? reply(200, { slug: "oncall-hud-acme" }) : reply(401, {});
      case "GET /repos/acme/demo/installation":
        if (!validJwt(auth)) return reply(401, { message: "bad JWT" });
        installationLookups += 1;
        return installationLookups > (input.installedAfter ?? 1)
          ? reply(200, { id: 77, permissions: { ...APP_PERMISSIONS } })
          : reply(404, { message: "Not Found" });
      case "POST /app/installations/77/access_tokens":
        return validJwt(auth)
          ? reply(201, { token: "ghs_minted", expires_at: "2099-01-01T00:00:00Z" })
          : reply(401, {});
      case "GET /repos/acme/demo/branches?per_page=100":
        return auth === "Bearer ghs_minted"
          ? reply(200, [{ name: "main" }])
          : reply(401, { message: "Bad credentials" });
      default:
        throw new Error(`unscripted request ${key}`);
    }
  };
  return { fetch, calls };
}

function setup(overrides: Partial<AppSetupOptions> & { fetch: HttpFetch }) {
  const keyDir = join(mkdtempSync(join(tmpdir(), "oncall-app-setup-")), "keys");
  const saved: Record<string, string> = {};
  const printed: string[] = [];
  let base = "";
  let opened: () => void = () => {};
  const pageReady = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const done = runAppSetup({
    repo: "acme/demo",
    port: 0,
    existing: {},
    keyDir,
    saveEnv: (values) => Object.assign(saved, values),
    print: (line) => {
      printed.push(line);
      if (line.startsWith("Open ")) opened();
    },
    pollMs: 1,
    onListening: (url) => {
      base = url;
    },
    ...overrides,
  });
  return { done, saved, printed, keyDir, pageReady, base: () => base };
}

function htmlText(html: string): string {
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function getWithHost(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("appManifest", () => {
  it("asks for Contents and Pull requests write, Metadata read and nothing else, private, no webhook events", () => {
    const manifest = appManifest("acme/demo", "http://127.0.0.1:8797");
    expect(manifest).toEqual({
      name: "oncall-hud-acme",
      url: "https://github.com/acme/demo",
      description: expect.stringContaining("acme/demo"),
      public: false,
      redirect_url: "http://127.0.0.1:8797/created",
      setup_url: "http://127.0.0.1:8797/installed",
      default_permissions: { contents: "write", pull_requests: "write", metadata: "read" },
      default_events: [],
    });
  });

  it("keeps the name within GitHub's 34 characters", () => {
    expect(appName("a-very-long-organization-name-indeed")).toHaveLength(34);
  });
});

describe("runAppSetup", () => {
  it("sends the owner to GitHub with the manifest, stores the app and reads back the installation", async () => {
    const github = fakeGitHub();
    const run = setup({ fetch: github.fetch });
    await run.pageReady;

    const html = await (await fetch(`${run.base()}/`)).text();
    const action = htmlText(String(/action="([^"]+)"/.exec(html)?.[1]));
    const manifest = JSON.parse(
      htmlText(String(/name="manifest" value="([^"]+)"/.exec(html)?.[1])),
    );
    expect(action).toMatch(/^https:\/\/github\.com\/settings\/apps\/new\?state=[0-9a-f]{32}$/);
    expect(manifest).toEqual(appManifest("acme/demo", run.base()));
    const state = new URL(action).searchParams.get("state");

    const forged = await fetch(`${run.base()}/created?code=c0de&state=forged`);
    expect(forged.status).toBe(400);
    expect(github.calls).not.toContain("POST /app-manifests/c0de/conversions");

    const created = await fetch(`${run.base()}/created?code=c0de&state=${state}`);
    expect(created.status).toBe(200);
    expect(await created.text()).toContain(
      'href="https://github.com/apps/oncall-hud-acme/installations/new"',
    );

    const result = await run.done;
    const keyFile = join(run.keyDir, "oncall-hud-acme.private-key.pem");
    expect(result).toEqual({ appId: "1234", installationId: "77", privateKeyFile: keyFile });
    expect(run.saved).toEqual({
      GITHUB_APP_ID: "1234",
      GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
      GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      GITHUB_APP_INSTALLATION_ID: "77",
    });
    expect(readFileSync(keyFile, "utf8")).toBe(PEM);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(statSync(run.keyDir).mode & 0o777).toBe(0o700);
    expect(github.calls).toEqual([
      "GET /users/acme",
      "POST /app-manifests/c0de/conversions",
      "GET /repos/acme/demo/installation",
      "GET /repos/acme/demo/installation",
      "POST /app/installations/77/access_tokens",
      "GET /repos/acme/demo/branches?per_page=100",
    ]);

    const terminal = run.printed.join("\n");
    expect(terminal).toContain("https://github.com/apps/oncall-hud-acme/installations/new");
    for (const secret of [
      WEBHOOK_SECRET,
      "client-secret-not-stored",
      "ghs_minted",
      "PRIVATE KEY",
    ]) {
      expect(terminal).not.toContain(secret);
    }
  });

  it("registers the app under the organization that owns the repository", async () => {
    const run = setup({ fetch: fakeGitHub({ ownerType: "Organization" }).fetch });
    await run.pageReady;
    const html = await (await fetch(`${run.base()}/`)).text();
    expect(html).toContain(
      'action="https://github.com/organizations/acme/settings/apps/new?state=',
    );
    const state = /state=([0-9a-f]{32})/.exec(html)?.[1];
    await fetch(`${run.base()}/created?code=c0de&state=${state}`);
    await run.done;
  });

  it("answers only requests addressed to 127.0.0.1 or localhost", async () => {
    const run = setup({ fetch: fakeGitHub().fetch });
    await run.pageReady;
    const port = new URL(run.base()).port;
    expect(await getWithHost(`${run.base()}/`, `evil.example:${port}`)).toBe(403);
    expect(await getWithHost(`${run.base()}/`, `localhost:${port}`)).toBe(200);
    const html = await (await fetch(`${run.base()}/`)).text();
    const state = /state=([0-9a-f]{32})/.exec(html)?.[1];
    await fetch(`${run.base()}/created?code=c0de&state=${state}`);
    await run.done;
  });

  it("resumes with the app already in .env, going straight to the installation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-app-setup-"));
    const keyFile = join(dir, "existing.pem");
    writeFileSync(keyFile, PEM, { mode: 0o600 });
    const github = fakeGitHub({ installedAfter: 0 });
    const run = setup({
      fetch: github.fetch,
      existing: { appId: "1234", privateKeyFile: keyFile },
    });
    expect(await run.done).toEqual({
      appId: "1234",
      installationId: "77",
      privateKeyFile: keyFile,
    });
    expect(run.saved).toEqual({ GITHUB_APP_INSTALLATION_ID: "77" });
    expect(github.calls.slice(0, 2)).toEqual(["GET /app", "GET /repos/acme/demo/installation"]);
  });

  it("stops waiting with the install link and a rerun hint when the app is never installed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-app-setup-"));
    const keyFile = join(dir, "existing.pem");
    writeFileSync(keyFile, PEM, { mode: 0o600 });
    const run = setup({
      fetch: fakeGitHub({ installedAfter: Number.POSITIVE_INFINITY }).fetch,
      existing: { appId: "1234", privateKeyFile: keyFile },
      installTimeoutMs: 20,
    });
    await expect(run.done).rejects.toThrow(
      "The app is not installed on acme/demo yet. Install it from https://github.com/apps/oncall-hud-acme/installations/new and run github:app-setup again",
    );
    expect(run.saved).toEqual({});
  });

  it("waits while the installation lacks a permission, saying which", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-app-setup-"));
    const keyFile = join(dir, "existing.pem");
    writeFileSync(keyFile, PEM, { mode: 0o600 });
    const base = fakeGitHub({ installedAfter: 0 });
    let lookups = 0;
    const fetch: HttpFetch = async (url, init) => {
      if (url.endsWith("/repos/acme/demo/installation") && ++lookups === 1) {
        return new Response(
          JSON.stringify({ id: 77, permissions: { contents: "read", metadata: "read" } }),
          { status: 200 },
        );
      }
      return base.fetch(url, init);
    };
    const run = setup({ fetch, existing: { appId: "1234", privateKeyFile: keyFile } });
    expect((await run.done).installationId).toBe("77");
    expect(run.printed).toContain(
      "The installation lacks contents: write, pull_requests: write. Accept the app's requested permissions on https://github.com/settings/installations/77.",
    );
  });
});
