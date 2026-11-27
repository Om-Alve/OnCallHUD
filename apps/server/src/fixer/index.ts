import type { Config } from "../config";
import { type GitHubSourceControl, gitRemoteUrl } from "../github";
import type { Workshop } from "../workshop";
import { AnthropicModel } from "./anthropic-model";
import { ClaudeWorkshop } from "./claude-workshop";

/**
 * The workshop on the real repository: Claude through the Anthropic API for diagnose and
 * revise, and git with the GitHub adapter's credentials, fetched per command, for everything.
 */
export function createWorkshop(
  config: {
    anthropic: NonNullable<Config["anthropic"]>;
    github: NonNullable<Config["github"]>;
  },
  deps: {
    github: Pick<GitHubSourceControl, "gitAuthEnv" | "openDraftPullRequest">;
    log: (message: string) => void;
  },
): Workshop {
  const { anthropic, github } = config;
  return new ClaudeWorkshop({
    model: new AnthropicModel({
      apiKey: anthropic.apiKey,
      model: anthropic.model,
      effort: anthropic.effort,
      ...(anthropic.baseUrl ? { baseUrl: anthropic.baseUrl } : {}),
    }),
    pullRequests: deps.github,
    remoteUrl: gitRemoteUrl(github.repo),
    workspace: { gitEnv: () => deps.github.gitAuthEnv() },
    maxTurns: anthropic.maxTurns,
    budgetMs: anthropic.budgetMs,
    log: deps.log,
  });
}
