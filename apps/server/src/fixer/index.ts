import type { Config } from "../config";
import { GitHubSourceControl, gitRemoteUrl } from "../github";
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
  const source = new GitHubSourceControl(github);
  return new ClaudeFixer({
    model: new AnthropicModel({
      apiKey: anthropic.apiKey,
      model: anthropic.model,
      effort: anthropic.effort,
      ...(anthropic.baseUrl ? { baseUrl: anthropic.baseUrl } : {}),
    }),
    runbooks,
    pullRequests: source,
    remoteUrl: gitRemoteUrl(github.repo),
    workspace: { gitEnv: () => source.gitAuthEnv() },
    maxTurns: anthropic.maxTurns,
    budgetMs: anthropic.budgetMs,
    log,
  });
}
