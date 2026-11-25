import type { Config } from "../config";
import { GitHubSourceControl, gitAuthEnv, gitRemoteUrl } from "../github";
import type { Logger } from "../incident-service";
import type { Runbooks } from "../ports";
import { AnthropicModel } from "./anthropic-model";
import { ClaudeFixer } from "./claude-fixer";

export function createClaudeFixer(
  anthropic: NonNullable<Config["anthropic"]>,
  github: NonNullable<Config["github"]>,
  runbooks: Runbooks,
  log: Logger,
): ClaudeFixer {
  return new ClaudeFixer({
    model: new AnthropicModel({
      apiKey: anthropic.apiKey,
      model: anthropic.model,
      effort: anthropic.effort,
      ...(anthropic.baseUrl ? { baseUrl: anthropic.baseUrl } : {}),
    }),
    runbooks,
    pullRequests: new GitHubSourceControl(github),
    remoteUrl: gitRemoteUrl(github.repo),
    workspace: { gitEnv: gitAuthEnv(github.token) },
    maxTurns: anthropic.maxTurns,
    budgetMs: anthropic.budgetMs,
    log,
  });
}
