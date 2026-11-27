import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { type AcceptMode, appJwt, GitHubSourceControl } from "./github";
import type { HttpFetch } from "./ports";
import { HeadMovedError } from "./ports";

const PR: PullRequest = {
  number: 7,
  url: "https://github.com/acme/demo/pull/7",
  branch: "oncall/fix-1-abc",
  status: "DRAFT",
  headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
};

function pull(overrides: Record<string, unknown> = {}) {
  return {
    number: 7,
    node_id: "PR_node7",
    html_url: "https://github.com/acme/demo/pull/7",
    state: "open",
    draft: true,
    merged: false,
    head: { ref: "oncall/fix-1-abc", sha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d" },
    ...overrides,
  };
}

type Reply = { status: number; body?: unknown };

/** Answers each "METHOD /path" from a script and records every call. */
function scriptedFetch(script: Record<string, Reply | (() => Reply)>) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const bearers: string[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const key = `${init.method} ${url.replace("https://api.github.com", "")}`;
    calls.push(key);
    bodies.push(init.body === undefined ? undefined : JSON.parse(String(init.body)));
    bearers.push(String(new Headers(init.headers).get("Authorization")).replace(/^Bearer /, ""));
    const entry = script[key];
    if (!entry) throw new Error(`unscripted request ${key}`);
    const reply = typeof entry === "function" ? entry() : entry;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
    });
  };
  return { fetch, calls, bodies, bearers };
}

function github(script: Record<string, Reply>, acceptMode: AcceptMode = "merge") {
  const scripted = scriptedFetch(script);
  const client = new GitHubSourceControl({
    repo: "acme/demo",
    auth: { token: "t" },
    acceptMode,
    fetch: scripted.fetch,
  });
  return { client, ...scripted };
}

const GET_PR = "GET /repos/acme/demo/pulls/7";
const NOTE = "Approved on OnCall HUD from Rahul's G2 (device dev_0a1b2c3d4e5f).";

describe("GitHubSourceControl.mergePullRequest", () => {
  it("marks a draft ready, then squash-merges it pinned to the tested head", async () => {
    const { client, calls, bodies } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /graphql": { status: 200, body: { data: {} } },
      "PUT /repos/acme/demo/pulls/7/merge": {
        status: 200,
        body: { sha: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e", merged: true },
      },
    });
    expect(await client.mergePullRequest(PR, NOTE)).toEqual({
      status: "MERGED",
      mergeSha: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
    });
    expect(calls).toEqual([GET_PR, "POST /graphql", "PUT /repos/acme/demo/pulls/7/merge"]);
    expect(bodies[1]).toMatchObject({ variables: { id: "PR_node7" } });
    expect(bodies[2]).toEqual({
      merge_method: "squash",
      sha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
      commit_message: NOTE,
    });
  });

  it("refuses a PR whose head moved, leaving it a draft and unmerged", async () => {
    const moved = { ref: "oncall/fix-1-abc", sha: "1111111111111111111111111111111111111111" };
    const { client, calls } = github({ [GET_PR]: { status: 200, body: pull({ head: moved }) } });
    const refused = await client.mergePullRequest(PR, NOTE).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HeadMovedError);
    expect(refused).toMatchObject({
      message: "PR changed after tests ran. Review it again.",
      expected: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
      actual: "1111111111111111111111111111111111111111",
    });
    expect(calls).toEqual([GET_PR]);
  });

  it("turns GitHub's 409 for a head that moved during the merge into the same refusal", async () => {
    const { client, calls } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /graphql": { status: 200, body: { data: {} } },
      "PUT /repos/acme/demo/pulls/7/merge": {
        status: 409,
        body: { message: "Head branch was modified. Review and try the merge again." },
      },
    });
    const refused = await client.mergePullRequest(PR, NOTE).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HeadMovedError);
    expect((refused as Error).message).toBe("PR changed after tests ran. Review it again.");
    expect(calls).toEqual([GET_PR, "POST /graphql", "PUT /repos/acme/demo/pulls/7/merge"]);
  });

  it("changes nothing on a PR that is already merged and answers with its merge commit", async () => {
    const merged = pull({
      state: "closed",
      merged: true,
      draft: false,
      merge_commit_sha: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
    });
    const { client, calls } = github({ [GET_PR]: { status: 200, body: merged } });
    expect(await client.mergePullRequest(PR, NOTE)).toEqual({
      status: "MERGED",
      mergeSha: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
    });
    expect(await client.mergedSha(PR)).toBe("5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e");
    expect(calls).toEqual([GET_PR, GET_PR]);
  });

  it("says an open PR is not merged yet", async () => {
    const { client } = github({ [GET_PR]: { status: 200, body: pull() } });
    expect(await client.mergedSha(PR)).toBeUndefined();
  });

  it("does not mark a moved PR ready when ACCEPT_MODE is ready", async () => {
    const moved = { ref: "oncall/fix-1-abc", sha: "1111111111111111111111111111111111111111" };
    const { client, calls } = github(
      { [GET_PR]: { status: 200, body: pull({ head: moved }) } },
      "ready",
    );
    await expect(client.mergePullRequest(PR, NOTE)).rejects.toBeInstanceOf(HeadMovedError);
    expect(calls).toEqual([GET_PR]);
  });

  it("only marks the PR ready when ACCEPT_MODE is ready", async () => {
    const { client, calls } = github(
      {
        [GET_PR]: { status: 200, body: pull() },
        "POST /graphql": { status: 200, body: { data: {} } },
      },
      "ready",
    );
    expect(await client.mergePullRequest(PR, NOTE)).toEqual({ status: "APPROVED" });
    expect(calls).toEqual([GET_PR, "POST /graphql"]);
  });

  it("turns a 422 into one line naming what failed and why", async () => {
    const { client } = github({
      [GET_PR]: { status: 200, body: pull({ draft: false }) },
      "PUT /repos/acme/demo/pulls/7/merge": {
        status: 422,
        body: {
          message: "Validation Failed",
          errors: [{ message: "Head branch was modified.\nReview and try again." }],
        },
      },
    });
    await expect(client.mergePullRequest(PR, NOTE)).rejects.toMatchObject({
      status: 422,
      message:
        "GitHub refused to merge PR #7 (422): Validation Failed; Head branch was modified. Review and try again.",
    });
  });

  it("reports GraphQL errors that arrive with status 200", async () => {
    const { client } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /graphql": { status: 200, body: { errors: [{ message: "Resource not accessible" }] } },
    });
    await expect(client.mergePullRequest(PR, NOTE)).rejects.toThrow(
      "GitHub could not mark PR #7 ready for review: Resource not accessible",
    );
  });

  it("names the token when GitHub answers 401", async () => {
    const { client } = github({ [GET_PR]: { status: 401, body: { message: "Bad credentials" } } });
    await expect(client.mergePullRequest(PR, NOTE)).rejects.toThrow(
      "GitHub rejected the token (401) trying to read PR #7; check GITHUB_TOKEN",
    );
  });
});

describe("GitHubSourceControl.mainHead", () => {
  it("reads the commit main points at", async () => {
    const { client, calls } = github({
      "GET /repos/acme/demo/branches/main": {
        status: 200,
        body: { name: "main", commit: { sha: "2222222222222222222222222222222222222222" } },
      },
    });
    expect(await client.mainHead()).toBe("2222222222222222222222222222222222222222");
    expect(calls).toEqual(["GET /repos/acme/demo/branches/main"]);
  });
});

describe("GitHubSourceControl.closePullRequest", () => {
  it("comments, closes and deletes the branch", async () => {
    const { client, calls, bodies } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /repos/acme/demo/issues/7/comments": { status: 201, body: {} },
      "PATCH /repos/acme/demo/pulls/7": { status: 200, body: pull({ state: "closed" }) },
      "DELETE /repos/acme/demo/git/refs/heads/oncall%2Ffix-1-abc": { status: 204 },
    });
    await client.closePullRequest(PR, "Rejected on glass");
    expect(calls).toEqual([
      GET_PR,
      "POST /repos/acme/demo/issues/7/comments",
      "PATCH /repos/acme/demo/pulls/7",
      "DELETE /repos/acme/demo/git/refs/heads/oncall%2Ffix-1-abc",
    ]);
    expect(bodies[1]).toEqual({ body: "Rejected on glass" });
    expect(bodies[2]).toEqual({ state: "closed" });
  });

  it("makes no write call on a PR that is already closed", async () => {
    const { client, calls } = github({
      [GET_PR]: { status: 200, body: pull({ state: "closed" }) },
    });
    await client.closePullRequest(PR, "Rejected on glass");
    expect(calls).toEqual([GET_PR]);
  });

  it("treats a branch that is already gone as deleted", async () => {
    const { client } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /repos/acme/demo/issues/7/comments": { status: 201, body: {} },
      "PATCH /repos/acme/demo/pulls/7": { status: 200, body: pull({ state: "closed" }) },
      "DELETE /repos/acme/demo/git/refs/heads/oncall%2Ffix-1-abc": {
        status: 422,
        body: { message: "Reference does not exist" },
      },
    });
    await expect(client.closePullRequest(PR, "x")).resolves.toBeUndefined();
  });
});

describe("GitHubSourceControl.pullRequestHead", () => {
  it("reads the PR's head commit and whether it is open", async () => {
    const moved = { ref: "oncall/fix-1-abc", sha: "1111111111111111111111111111111111111111" };
    const { client } = github({ [GET_PR]: { status: 200, body: pull({ head: moved }) } });
    expect(await client.pullRequestHead(PR)).toEqual({ headSha: moved.sha, open: true });
  });
});

describe("GitHubSourceControl.discardBranch", () => {
  const LIST = "GET /repos/acme/demo/pulls?state=open&head=acme%3Aoncall%2Ffix-1-abc&per_page=100";
  const DELETE = "DELETE /repos/acme/demo/git/refs/heads/oncall%2Ffix-1-abc";

  it("closes every open PR from the branch with the note, then deletes the branch", async () => {
    const { client, calls, bodies } = github({
      [LIST]: { status: 200, body: [pull()] },
      "POST /repos/acme/demo/issues/7/comments": { status: 201, body: {} },
      "PATCH /repos/acme/demo/pulls/7": { status: 200, body: pull({ state: "closed" }) },
      [DELETE]: { status: 204 },
    });
    await client.discardBranch("oncall/fix-1-abc", "Left by an interrupted run");
    expect(calls).toEqual([
      LIST,
      "POST /repos/acme/demo/issues/7/comments",
      "PATCH /repos/acme/demo/pulls/7",
      DELETE,
    ]);
    expect(bodies[1]).toEqual({ body: "Left by an interrupted run" });
  });

  it("deletes a branch that never got a PR, and repeats without an error once it is gone", async () => {
    const { client, calls } = github({
      [LIST]: { status: 200, body: [] },
      [DELETE]: { status: 422, body: { message: "Reference does not exist" } },
    });
    await expect(client.discardBranch("oncall/fix-1-abc", "x")).resolves.toBeUndefined();
    expect(calls).toEqual([LIST, DELETE]);
  });
});

describe("GitHubSourceControl.openDraftPullRequest", () => {
  it("opens a draft against main and returns its number, url and branch", async () => {
    const { client, bodies } = github({
      "POST /repos/acme/demo/pulls": { status: 201, body: pull() },
    });
    expect(
      await client.openDraftPullRequest({ branch: "oncall/fix-1-abc", title: "Fix", body: "b" }),
    ).toEqual({
      number: 7,
      url: "https://github.com/acme/demo/pull/7",
      branch: "oncall/fix-1-abc",
    });
    expect(bodies[0]).toEqual({
      title: "Fix",
      head: "oncall/fix-1-abc",
      base: "main",
      body: "b",
      draft: true,
    });
  });
});

describe("GitHubSourceControl.gitAuthEnv", () => {
  it("hands git the personal token as a basic auth header for github.com, asking GitHub nothing", async () => {
    const { client, calls } = github({});
    const env = await client.gitAuthEnv();
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(
      `AUTHORIZATION: basic ${Buffer.from("x-access-token:t").toString("base64")}`,
    );
    expect(calls).toEqual([]);
  });
});

describe("GitHub wiring", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };

  it("uses GitHub for source control when the whole group is set", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({ ...base, GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t" }),
      (message) => logged.push(message),
    );
    expect(ports.sourceControl).toBeInstanceOf(GitHubSourceControl);
    expect(logged[0]).toContain("sourceControl=github");
  });

  it("refuses to start with half the group, naming the missing variable", () => {
    expect(() => loadConfig({ ...base, GITHUB_REPO: "acme/demo" })).toThrow(
      "GITHUB_TOKEN is required when GITHUB_REPO is set.",
    );
  });

  it("defaults ACCEPT_MODE to merge", () => {
    expect(loadConfig({ ...base, GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t" }).github).toEqual({
      repo: "acme/demo",
      auth: { token: "t" },
      acceptMode: "merge",
    });
  });
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = Date.parse("2026-11-27T10:00:00Z");
const MINT = "POST /app/installations/99/access_tokens";

function decodeJwt(jwt: string) {
  const [header, payload, signature] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(String(header), "base64url").toString()),
    payload: JSON.parse(Buffer.from(String(payload), "base64url").toString()),
    valid: verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(String(signature), "base64url"),
    ),
  };
}

/** A fake GitHub that mints ghs_1, ghs_2, ... each living one hour from the fake clock. */
function app(script: Record<string, Reply> = {}) {
  const clock = { now: NOW };
  let mints = 0;
  const scripted = scriptedFetch({
    ...script,
    [MINT]: () => {
      mints += 1;
      return {
        status: 201,
        body: { token: `ghs_${mints}`, expires_at: new Date(clock.now + 3_600_000).toISOString() },
      };
    },
  });
  const client = new GitHubSourceControl({
    repo: "acme/demo",
    auth: { appId: "1234", privateKey, installationId: "99" },
    acceptMode: "merge",
    fetch: scripted.fetch,
    now: () => clock.now,
  });
  return { client, clock, mints: () => mints, ...scripted };
}

function basicToken(env: Record<string, string>): string {
  const basic = String(env.GIT_CONFIG_VALUE_0).replace("AUTHORIZATION: basic ", "");
  return Buffer.from(basic, "base64").toString().replace("x-access-token:", "");
}

describe("appJwt", () => {
  it("signs an RS256 JWT for the app, backdated a minute and valid for at most ten", () => {
    const jwt = decodeJwt(appJwt("1234", privateKey, NOW));
    expect(jwt.valid).toBe(true);
    expect(jwt.header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(jwt.payload).toEqual({ iss: "1234", iat: NOW / 1000 - 60, exp: NOW / 1000 + 540 });
  });
});

describe("GitHubSourceControl with a GitHub App", () => {
  it("exchanges a signed JWT for a token scoped to the repository, then calls with that token", async () => {
    const { client, calls, bodies, bearers } = app({
      [GET_PR]: { status: 200, body: pull({ merged: true }) },
    });
    expect(await client.mergePullRequest(PR, NOTE)).toEqual({ status: "MERGED" });
    expect(calls).toEqual([MINT, GET_PR]);
    expect(bodies[0]).toEqual({ repositories: ["demo"] });
    const jwt = decodeJwt(String(bearers[0]));
    expect(jwt.valid).toBe(true);
    expect(jwt.payload.iss).toBe("1234");
    expect(bearers[1]).toBe("ghs_1");
  });

  it("mints once for concurrent requests and reuses the token while it has time left", async () => {
    const { client, clock, mints } = app({
      "GET /repos/acme/demo/branches?per_page=100": { status: 200, body: [] },
    });
    await Promise.all([client.listBranches(), client.listBranches(), client.token()]);
    clock.now += 54 * 60_000;
    expect(await client.token()).toBe("ghs_1");
    expect(mints()).toBe(1);
  });

  it("mints a new token once less than five minutes are left", async () => {
    const { client, clock } = app();
    expect(await client.token()).toBe("ghs_1");
    clock.now += 55 * 60_000 + 1;
    expect(await client.token()).toBe("ghs_2");
  });

  it("gives each git command a token that is still fresh, never the one from startup", async () => {
    const { client, clock } = app();
    const first = await client.gitAuthEnv();
    expect(first.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(basicToken(first)).toBe("ghs_1");
    clock.now += 2 * 3_600_000;
    expect(basicToken(await client.gitAuthEnv())).toBe("ghs_2");
  });

  it("tries again after a failed mint instead of keeping the failure", async () => {
    let fail = true;
    const clock = { now: NOW };
    const fetch: HttpFetch = async () =>
      fail
        ? new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })
        : new Response(
            JSON.stringify({
              token: "ghs_ok",
              expires_at: new Date(NOW + 3_600_000).toISOString(),
            }),
            {
              status: 201,
            },
          );
    const client = new GitHubSourceControl({
      repo: "acme/demo",
      auth: { appId: "1234", privateKey, installationId: "99" },
      acceptMode: "merge",
      fetch,
      now: () => clock.now,
    });
    await expect(client.token()).rejects.toThrow(
      "GitHub rejected the app's credentials (401) trying to get an installation token for acme/demo; check GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE",
    );
    fail = false;
    expect(await client.token()).toBe("ghs_ok");
  });

  it("names the installation's permissions when GitHub answers 403", async () => {
    const { client } = app({
      [GET_PR]: { status: 403, body: { message: "Resource not accessible by integration" } },
    });
    await expect(client.mergePullRequest(PR, NOTE)).rejects.toThrow(
      "GitHub denied permission (403) to read PR #7 in acme/demo: Resource not accessible by integration; the app's installation needs Contents and Pull requests write access",
    );
  });
});

describe("GitHub App config", () => {
  const base = { SENTRY_WEBHOOK_SECRET: "x", OWNER_SECRET: "0123456789abcdef0123456789abcdef" };
  const dir = mkdtempSync(join(tmpdir(), "oncall-github-app-"));
  const keyFile = join(dir, "app.pem");
  writeFileSync(keyFile, privateKey.export({ type: "pkcs1", format: "pem" }), { mode: 0o600 });
  const appGroup = {
    GITHUB_REPO: "acme/demo",
    GITHUB_APP_ID: "1234",
    GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
    GITHUB_APP_INSTALLATION_ID: "99",
  };

  it("picks the App over GITHUB_TOKEN when its group is complete", () => {
    const logged: string[] = [];
    const config = loadConfig({ ...base, ...appGroup, GITHUB_TOKEN: "t" });
    expect(config.github?.auth).toMatchObject({ appId: "1234", installationId: "99" });
    expect(config.github?.auth).not.toHaveProperty("token");
    buildPorts(config, (message) => logged.push(message));
    expect(logged[0]).toContain("workshop=fake sourceControl=github-app");
  });

  it("loads the key so it signs a JWT the matching public key verifies", () => {
    const auth = loadConfig({ ...base, ...appGroup }).github?.auth;
    if (!auth || "token" in auth) throw new Error("expected App auth");
    expect(decodeJwt(appJwt(auth.appId, auth.privateKey, NOW)).valid).toBe(true);
  });

  it("refuses a half-filled App group, naming what is missing, even with GITHUB_TOKEN set", () => {
    expect(() =>
      loadConfig({ ...base, GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t", GITHUB_APP_ID: "1234" }),
    ).toThrow(
      "GITHUB_APP_PRIVATE_KEY_FILE and GITHUB_APP_INSTALLATION_ID are required when GITHUB_REPO and GITHUB_APP_ID are set.",
    );
  });

  it("refuses the App group without GITHUB_REPO", () => {
    const { GITHUB_REPO: _, ...withoutRepo } = appGroup;
    expect(() => loadConfig({ ...base, ...withoutRepo })).toThrow("GITHUB_REPO is required when");
  });

  it("refuses an id that is not a number", () => {
    expect(() => loadConfig({ ...base, ...appGroup, GITHUB_APP_INSTALLATION_ID: "abc" })).toThrow(
      "GITHUB_APP_INSTALLATION_ID must be a number, got abc.",
    );
  });

  it("names a key file it cannot read without showing any key material", () => {
    const missing = join(dir, "missing.pem");
    expect(() =>
      loadConfig({ ...base, ...appGroup, GITHUB_APP_PRIVATE_KEY_FILE: missing }),
    ).toThrow(`GITHUB_APP_PRIVATE_KEY_FILE ${missing} cannot be read (ENOENT).`);
  });

  it("names a file that is not a PEM key, without echoing its contents", () => {
    const notKey = join(dir, "not-a-key.pem");
    writeFileSync(notKey, "secret-looking-text");
    let message = "";
    try {
      loadConfig({ ...base, ...appGroup, GITHUB_APP_PRIVATE_KEY_FILE: notKey });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(`GITHUB_APP_PRIVATE_KEY_FILE ${notKey} is not a PEM private key.`);
    expect(message).not.toContain("secret-looking-text");
  });
});
