import type { PullRequest } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { buildPorts } from "./compose";
import { loadConfig } from "./config";
import { type AcceptMode, GitHubSourceControl, type HttpFetch } from "./github";
import { HeadMovedError } from "./ports";

const PR: PullRequest = {
  number: 7,
  url: "https://github.com/acme/demo/pull/7",
  branch: "oncall/fix-1-abc",
  testsPassed: 17,
  testsTotal: 17,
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
function scriptedFetch(script: Record<string, Reply>) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const key = `${init.method} ${url.replace("https://api.github.com", "")}`;
    calls.push(key);
    bodies.push(init.body === undefined ? undefined : JSON.parse(String(init.body)));
    const reply = script[key];
    if (!reply) throw new Error(`unscripted request ${key}`);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
    });
  };
  return { fetch, calls, bodies };
}

function github(script: Record<string, Reply>, acceptMode: AcceptMode = "merge") {
  const scripted = scriptedFetch(script);
  const client = new GitHubSourceControl({
    repo: "acme/demo",
    token: "t",
    acceptMode,
    fetch: scripted.fetch,
  });
  return { client, ...scripted };
}

const GET_PR = "GET /repos/acme/demo/pulls/7";

describe("GitHubSourceControl.mergePullRequest", () => {
  it("marks a draft ready, then squash-merges it pinned to the tested head", async () => {
    const { client, calls, bodies } = github({
      [GET_PR]: { status: 200, body: pull() },
      "POST /graphql": { status: 200, body: { data: {} } },
      "PUT /repos/acme/demo/pulls/7/merge": { status: 200, body: { merged: true } },
    });
    expect(await client.mergePullRequest(PR)).toBe("MERGED");
    expect(calls).toEqual([GET_PR, "POST /graphql", "PUT /repos/acme/demo/pulls/7/merge"]);
    expect(bodies[1]).toMatchObject({ variables: { id: "PR_node7" } });
    expect(bodies[2]).toEqual({
      merge_method: "squash",
      sha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
    });
  });

  it("refuses a PR whose head moved, leaving it a draft and unmerged", async () => {
    const moved = { ref: "oncall/fix-1-abc", sha: "1111111111111111111111111111111111111111" };
    const { client, calls } = github({ [GET_PR]: { status: 200, body: pull({ head: moved }) } });
    const refused = await client.mergePullRequest(PR).catch((error: unknown) => error);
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
    const refused = await client.mergePullRequest(PR).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HeadMovedError);
    expect((refused as Error).message).toBe("PR changed after tests ran. Review it again.");
    expect(calls).toEqual([GET_PR, "POST /graphql", "PUT /repos/acme/demo/pulls/7/merge"]);
  });

  it("changes nothing on a PR that is already merged", async () => {
    const { client, calls } = github({
      [GET_PR]: { status: 200, body: pull({ state: "closed", merged: true, draft: false }) },
    });
    expect(await client.mergePullRequest(PR)).toBe("MERGED");
    expect(calls).toEqual([GET_PR]);
  });

  it("does not mark a moved PR ready when ACCEPT_MODE is ready", async () => {
    const moved = { ref: "oncall/fix-1-abc", sha: "1111111111111111111111111111111111111111" };
    const { client, calls } = github(
      { [GET_PR]: { status: 200, body: pull({ head: moved }) } },
      "ready",
    );
    await expect(client.mergePullRequest(PR)).rejects.toBeInstanceOf(HeadMovedError);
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
    expect(await client.mergePullRequest(PR)).toBe("APPROVED");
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
    await expect(client.mergePullRequest(PR)).rejects.toMatchObject({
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
    await expect(client.mergePullRequest(PR)).rejects.toThrow(
      "GitHub could not mark PR #7 ready for review: Resource not accessible",
    );
  });

  it("names the token when GitHub answers 401", async () => {
    const { client } = github({ [GET_PR]: { status: 401, body: { message: "Bad credentials" } } });
    await expect(client.mergePullRequest(PR)).rejects.toThrow(
      "GitHub rejected the token (401) trying to read PR #7; check GITHUB_TOKEN",
    );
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
  const base = { SENTRY_WEBHOOK_SECRET: "x", HUD_TOKEN: "0123456789abcdef0123456789abcdef" };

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
      token: "t",
      acceptMode: "merge",
    });
  });
});
