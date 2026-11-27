import type { PullRequest, PullRequestStatus } from "@oncall-hud/protocol";
import { z } from "zod";
import { HeadMovedError, type SourceControl } from "./ports";

export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;
export type AcceptMode = "merge" | "ready";

export interface GitHubOptions {
  /** owner/name */
  repo: string;
  token: string;
  acceptMode: AcceptMode;
  fetch?: HttpFetch;
  apiUrl?: string;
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
  head: z.object({ ref: z.string(), sha: z.string() }),
});
type Pull = z.infer<typeof PullSchema>;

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

export class GitHubSourceControl implements SourceControl {
  private readonly fetch: HttpFetch;
  private readonly apiUrl: string;

  constructor(private readonly options: GitHubOptions) {
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.apiUrl = options.apiUrl ?? "https://api.github.com";
  }

  get repo(): string {
    return this.options.repo;
  }

  /** Environment that lets one git command authenticate to github.com. Ask again per command. */
  async gitAuthEnv(): Promise<Record<string, string>> {
    return gitAuthEnv(await this.token());
  }

  /** The token for the next request. */
  async token(): Promise<string> {
    return this.options.token;
  }

  async mergePullRequest(pullRequest: PullRequest): Promise<PullRequestStatus> {
    const pull = await this.getPull(pullRequest.number);
    if (pull.merged) return "MERGED";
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
    if (this.options.acceptMode === "ready") return "APPROVED";
    try {
      await this.request(
        "PUT",
        `/repos/${this.repo}/pulls/${pull.number}/merge`,
        { merge_method: "squash", sha: pullRequest.headSha },
        `merge PR #${pull.number}`,
      );
    } catch (error) {
      // GitHub answers 409 when `sha` is no longer the PR's head.
      if (error instanceof GitHubError && error.status === 409) {
        throw new HeadMovedError(pullRequest.headSha, undefined);
      }
      throw error;
    }
    return "MERGED";
  }

  async closePullRequest(pullRequest: Pick<PullRequest, "number">, note: string): Promise<void> {
    const pull = await this.getPull(pullRequest.number);
    if (pull.state === "closed") return;
    await this.request(
      "POST",
      `/repos/${this.repo}/issues/${pull.number}/comments`,
      { body: note },
      `comment on PR #${pull.number}`,
    );
    await this.request(
      "PATCH",
      `/repos/${this.repo}/pulls/${pull.number}`,
      { state: "closed" },
      `close PR #${pull.number}`,
    );
    await this.deleteBranch(pull.head.ref);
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
    let response: Response;
    try {
      response = await this.fetch(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${await this.token()}`,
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
    switch (status) {
      case 401:
        return oneLine(`GitHub rejected the token (401) trying to ${action}; check GITHUB_TOKEN`);
      case 403:
        return oneLine(
          `GitHub denied permission (403) to ${action} in ${this.repo}${why}; the token needs contents and pull request write access`,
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
