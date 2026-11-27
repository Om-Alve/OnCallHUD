import { type KeyObject, sign } from "node:crypto";
import type { PullRequest } from "@oncall-hud/protocol";
import { z } from "zod";
import { HeadMovedError, type MergeResult, type SourceControl } from "./ports";

export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;
export type AcceptMode = "merge" | "ready";

/** A GitHub App installation; the server mints its own one-hour installation tokens. */
export interface GitHubAppAuth {
  appId: string;
  privateKey: KeyObject;
  installationId: string;
}
export type GitHubAuth = { token: string } | GitHubAppAuth;

export interface GitHubOptions {
  /** owner/name */
  repo: string;
  auth: GitHubAuth;
  acceptMode: AcceptMode;
  fetch?: HttpFetch;
  apiUrl?: string;
  now?: () => number;
}

export interface OpenedPullRequest {
  number: number;
  url: string;
  branch: string;
}

const PullSchema = z.object({
  number: z.number().int().positive(),
  node_id: z.string(),
  html_url: z.string(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().default(false),
  merged: z.boolean().default(false),
  merge_commit_sha: z.string().nullish(),
  head: z.object({ ref: z.string(), sha: z.string() }),
});
type Pull = z.infer<typeof PullSchema>;

const MergeAnswerSchema = z.object({ sha: z.string() });
const BranchSchema = z.object({ commit: z.object({ sha: z.string() }) });

const PullListSchema = z.array(
  z.object({ number: z.number().int().positive(), head: z.object({ ref: z.string() }) }),
);
const BranchListSchema = z.array(z.object({ name: z.string() }));

const ErrorBodySchema = z.object({
  message: z.string().optional(),
  errors: z
    .array(z.union([z.object({ message: z.string() }).loose(), z.string(), z.unknown()]))
    .optional(),
});

const InstallationTokenSchema = z.object({ token: z.string().min(1), expires_at: z.string() });
// An installation token lives one hour. One this close to its end is replaced before use, so a
// clone or push that starts with it does not outlive it.
const TOKEN_MARGIN_MS = 5 * 60_000;

const GraphQlSchema = z.object({
  errors: z.array(z.object({ message: z.string() })).optional(),
});

/** A GitHub failure with a one-line message a person can act on. */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

function detail(body: unknown): string {
  const parsed = ErrorBodySchema.safeParse(body);
  if (!parsed.success) return "";
  const extra = (parsed.data.errors ?? [])
    .map((error) =>
      typeof error === "string"
        ? error
        : typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : "",
    )
    .filter((text) => text.length > 0);
  return [parsed.data.message, ...extra].filter(Boolean).join("; ");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/**
 * The app's own RS256 JWT, which GitHub accepts in exchange for an installation token. Issued a
 * minute in the past for clock drift and valid for nine minutes; GitHub refuses more than ten.
 */
export function appJwt(appId: string, privateKey: KeyObject, nowMs: number): string {
  const issuedAt = Math.floor(nowMs / 1000) - 60;
  const unsigned = `${base64Url({ alg: "RS256", typ: "JWT" })}.${base64Url({
    iat: issuedAt,
    exp: issuedAt + 600,
    iss: appId,
  })}`;
  const signature = sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

interface MintedToken {
  token: string;
  expiresAtMs: number;
}

export class GitHubSourceControl implements SourceControl {
  private readonly fetch: HttpFetch;
  private readonly apiUrl: string;
  private readonly now: () => number;
  private cached?: MintedToken;
  // Concurrent callers share one mint instead of each asking GitHub for a token.
  private minting?: Promise<MintedToken>;

  constructor(private readonly options: GitHubOptions) {
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.apiUrl = options.apiUrl ?? "https://api.github.com";
    this.now = options.now ?? Date.now;
  }

  get repo(): string {
    return this.options.repo;
  }

  /**
   * Environment that lets one git command authenticate to github.com, with an installation
   * token that has at least five minutes left when the app authenticates. Ask again per command.
   */
  async gitAuthEnv(): Promise<Record<string, string>> {
    return gitAuthEnv(await this.token());
  }

  /** The token for the next request: the personal token, or a fresh installation token. */
  async token(): Promise<string> {
    const auth = this.options.auth;
    if ("token" in auth) return auth.token;
    if (this.cached && this.cached.expiresAtMs - this.now() > TOKEN_MARGIN_MS) {
      return this.cached.token;
    }
    this.minting ??= this.mintInstallationToken(auth)
      .then((minted) => {
        this.cached = minted;
        return minted;
      })
      .finally(() => {
        this.minting = undefined;
      });
    return (await this.minting).token;
  }

  private async mintInstallationToken(auth: GitHubAppAuth): Promise<MintedToken> {
    const [, name] = this.repo.split("/");
    const body = InstallationTokenSchema.parse(
      await this.send(
        "POST",
        `/app/installations/${auth.installationId}/access_tokens`,
        // Scoped to the one repository, whatever else the installation can reach.
        { repositories: [name] },
        `get an installation token for ${this.repo}`,
        appJwt(auth.appId, auth.privateKey, this.now()),
      ),
    );
    return { token: body.token, expiresAtMs: Date.parse(body.expires_at) };
  }

  async mainHead(): Promise<string> {
    const branch = BranchSchema.parse(
      await this.request("GET", `/repos/${this.repo}/branches/main`, undefined, "read main"),
    );
    return branch.commit.sha;
  }

  async mergedSha(pullRequest: Pick<PullRequest, "number">): Promise<string | undefined> {
    const pull = await this.getPull(pullRequest.number);
    return pull.merged ? (pull.merge_commit_sha ?? undefined) : undefined;
  }

  async mergePullRequest(pullRequest: PullRequest, note: string): Promise<MergeResult> {
    const pull = await this.getPull(pullRequest.number);
    if (pull.merged) {
      return {
        status: "MERGED",
        ...(pull.merge_commit_sha ? { mergeSha: pull.merge_commit_sha } : {}),
      };
    }
    if (pull.state === "closed") {
      throw new GitHubError(`PR #${pull.number} is closed; reopen it on GitHub to merge`, 409);
    }
    // Checked before marking it ready, so a moved head leaves the PR a draft. Should the head move
    // between this read and the merge, GitHub refuses the pinned merge and the PR is only marked
    // ready for review, which merges nothing.
    if (pull.head.sha !== pullRequest.headSha) {
      throw new HeadMovedError(pullRequest.headSha, pull.head.sha);
    }
    if (pull.draft) await this.markReady(pull);
    if (this.options.acceptMode === "ready") return { status: "APPROVED" };
    let answer: unknown;
    try {
      answer = await this.request(
        "PUT",
        `/repos/${this.repo}/pulls/${pull.number}/merge`,
        { merge_method: "squash", sha: pullRequest.headSha, commit_message: note },
        `merge PR #${pull.number}`,
      );
    } catch (error) {
      // GitHub answers 409 when `sha` is no longer the PR's head.
      if (error instanceof GitHubError && error.status === 409) {
        throw new HeadMovedError(pullRequest.headSha, undefined);
      }
      throw error;
    }
    return { status: "MERGED", mergeSha: MergeAnswerSchema.parse(answer).sha };
  }

  async pullRequestHead(
    pullRequest: Pick<PullRequest, "number">,
  ): Promise<{ headSha: string; open: boolean }> {
    const pull = await this.getPull(pullRequest.number);
    return { headSha: pull.head.sha, open: pull.state === "open" };
  }

  async closePullRequest(pullRequest: Pick<PullRequest, "number">, note: string): Promise<void> {
    const pull = await this.getPull(pullRequest.number);
    if (pull.state === "closed") return;
    await this.closeWithNote(pull.number, note);
    await this.deleteBranch(pull.head.ref);
  }

  async discardBranch(branch: string, note: string): Promise<void> {
    const [owner] = this.repo.split("/");
    const head = encodeURIComponent(`${owner}:${branch}`);
    const pulls = PullListSchema.parse(
      await this.request(
        "GET",
        `/repos/${this.repo}/pulls?state=open&head=${head}&per_page=100`,
        undefined,
        `list the open PRs from ${branch}`,
      ),
    );
    for (const pull of pulls) await this.closeWithNote(pull.number, note);
    await this.deleteBranch(branch);
  }

  private async closeWithNote(number: number, note: string): Promise<void> {
    await this.request(
      "POST",
      `/repos/${this.repo}/issues/${number}/comments`,
      { body: note },
      `comment on PR #${number}`,
    );
    await this.request(
      "PATCH",
      `/repos/${this.repo}/pulls/${number}`,
      { state: "closed" },
      `close PR #${number}`,
    );
  }

  async openDraftPullRequest(input: {
    branch: string;
    title: string;
    body: string;
    base?: string;
  }): Promise<OpenedPullRequest> {
    const pull = PullSchema.parse(
      await this.request(
        "POST",
        `/repos/${this.repo}/pulls`,
        {
          title: input.title,
          head: input.branch,
          base: input.base ?? "main",
          body: input.body,
          draft: true,
        },
        `open a draft PR from ${input.branch}`,
      ),
    );
    return { number: pull.number, url: pull.html_url, branch: pull.head.ref };
  }

  async listOpenPullRequests(): Promise<{ number: number; branch: string }[]> {
    const pulls = PullListSchema.parse(
      await this.request(
        "GET",
        `/repos/${this.repo}/pulls?state=open&per_page=100`,
        undefined,
        "list open PRs",
      ),
    );
    return pulls.map((pull) => ({ number: pull.number, branch: pull.head.ref }));
  }

  async listBranches(): Promise<string[]> {
    const branches = BranchListSchema.parse(
      await this.request(
        "GET",
        `/repos/${this.repo}/branches?per_page=100`,
        undefined,
        "list branches",
      ),
    );
    return branches.map((branch) => branch.name);
  }

  /** Deletes a branch; a branch that is already gone is not an error. */
  async deleteBranch(branch: string): Promise<void> {
    try {
      await this.request(
        "DELETE",
        `/repos/${this.repo}/git/refs/heads/${encodeURIComponent(branch)}`,
        undefined,
        `delete branch ${branch}`,
      );
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return;
      throw error;
    }
  }

  private async getPull(number: number): Promise<Pull> {
    return PullSchema.parse(
      await this.request(
        "GET",
        `/repos/${this.repo}/pulls/${number}`,
        undefined,
        `read PR #${number}`,
      ),
    );
  }

  private async markReady(pull: Pull): Promise<void> {
    const body = GraphQlSchema.parse(
      await this.request(
        "POST",
        "/graphql",
        {
          query:
            "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }",
          variables: { id: pull.node_id },
        },
        `mark PR #${pull.number} ready for review`,
      ),
    );
    const message = body.errors?.map((error) => error.message).join("; ");
    if (message) {
      throw new GitHubError(
        oneLine(`GitHub could not mark PR #${pull.number} ready for review: ${message}`),
        200,
      );
    }
  }

  private async request(
    method: string,
    path: string,
    body: unknown,
    action: string,
  ): Promise<unknown> {
    return this.send(method, path, body, action, await this.token());
  }

  private async send(
    method: string,
    path: string,
    body: unknown,
    action: string,
    bearer: string,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetch(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${bearer}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "oncall-hud",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GitHubError(oneLine(`Could not reach GitHub to ${action}: ${reason}`), 0);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (response.ok) return parsed;
    throw new GitHubError(this.describe(response.status, action, detail(parsed)), response.status);
  }

  private describe(status: number, action: string, reason: string): string {
    const why = reason ? `: ${reason}` : "";
    const app = !("token" in this.options.auth);
    switch (status) {
      case 401:
        return app
          ? oneLine(
              `GitHub rejected the app's credentials (401) trying to ${action}; check GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE`,
            )
          : oneLine(`GitHub rejected the token (401) trying to ${action}; check GITHUB_TOKEN`);
      case 403:
        return oneLine(
          `GitHub denied permission (403) to ${action} in ${this.repo}${why}; ${
            app
              ? "the app's installation needs Contents and Pull requests write access"
              : "the token needs contents and pull request write access"
          }`,
        );
      case 404:
        return oneLine(`GitHub found nothing (404) trying to ${action} in ${this.repo}${why}`);
      default:
        return oneLine(`GitHub refused to ${action} (${status})${why}`);
    }
  }
}

export function gitRemoteUrl(repo: string): string {
  return `https://github.com/${repo}.git`;
}

/**
 * Environment that lets git authenticate to github.com with the token, without putting the
 * token in a remote URL, a command line or a config file on disk.
 */
export function gitAuthEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    GIT_TERMINAL_PROMPT: "0",
  };
}
