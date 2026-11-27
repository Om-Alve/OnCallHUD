import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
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
  return { client, clock, ...scripted };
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

  it("mints a new token once less than five minutes are left", async () => {
    const { client, clock } = app();
    expect(await client.token()).toBe("ghs_1");
    clock.now += 55 * 60_000 + 1;
    expect(await client.token()).toBe("ghs_2");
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

  it("refuses a half-filled App group, naming what is missing, even with GITHUB_TOKEN set", () => {
    expect(() =>
      loadConfig({ ...base, GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t", GITHUB_APP_ID: "1234" }),
    ).toThrow(
      "GITHUB_APP_PRIVATE_KEY_FILE and GITHUB_APP_INSTALLATION_ID are required when GITHUB_REPO and GITHUB_APP_ID are set.",
    );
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
