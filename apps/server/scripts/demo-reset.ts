// Puts the demo repositories back to their buggy commits: checkout-api (the first of
// GITHUB_REPO) to 2.14.3 and inventory-api (the repository GITHUB_REPO gives that project) to
// 1.8.0. For each it rebuilds main with the app's build-history.sh, closes every open PR and
// deletes every branch except main. Safe to run twice.
// With the Sentry group set it first resolves the open issues of both projects, so the next
// crash regresses its issue and the alert fires.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadGitHubConfig, loadSentryConfig } from "../src/config";
import { GitHubSourceControl, gitRemoteUrl } from "../src/github";
import { resetIssues, SentryApi } from "../src/sentry-api";

const CHECKOUT = "checkout-api";
const INVENTORY = "inventory-api";

const githubConfig = loadGitHubConfig(process.env);
const inventoryRepo = githubConfig?.repoByProject.get(INVENTORY);

const sentry = loadSentryConfig(process.env);
if (sentry) {
  if (sentry.project !== CHECKOUT && process.env.SENTRY_RESET_ANY_PROJECT !== "1") {
    console.error(
      `demo:reset resolves Sentry issues only in ${CHECKOUT} and ${INVENTORY}, not ${sentry.project}. Set SENTRY_RESET_ANY_PROJECT=1 to allow it; nothing done.`,
    );
    process.exit(1);
  }
  for (const project of [sentry.project, ...(inventoryRepo ? [INVENTORY] : [])]) {
    const outcome = await resetIssues(new SentryApi({ ...sentry, project }));
    if (outcome.action === "none") console.log(`Sentry ${project}: no unresolved issues`);
    else {
      console.log(
        `Sentry ${project}: ${outcome.action} ${outcome.issueIds.length} issue(s) ${outcome.issueIds.join(", ")}`,
      );
    }
  }
} else {
  console.log("Sentry group not set; Sentry issues left as they are.");
}

if (!githubConfig) {
  console.error(
    "demo:reset needs GITHUB_REPO with the GitHub App group or GITHUB_TOKEN in oncall-hud/.env; nothing done.",
  );
  process.exit(1);
}

const targets = [
  { app: CHECKOUT, repo: githubConfig.repo, release: "2.14.3" },
  ...(inventoryRepo ? [{ app: INVENTORY, repo: inventoryRepo, release: "1.8.0" }] : []),
];
for (const { app, repo, release } of targets) {
  const github = new GitHubSourceControl({
    repo,
    auth: githubConfig.auth,
    acceptMode: githubConfig.acceptMode,
  });

  for (const pull of await github.listOpenPullRequests()) {
    await github.closePullRequest({ number: pull.number }, "Closed by `pnpm demo:reset`.");
    console.log(`${repo}: closed PR #${pull.number} (${pull.branch})`);
  }

  for (const branch of await github.listBranches()) {
    if (branch === "main") continue;
    await github.deleteBranch(branch);
    console.log(`${repo}: deleted branch ${branch}`);
  }

  const script = fileURLToPath(
    new URL(`../../../demo/${app}/scripts/build-history.sh`, import.meta.url),
  );
  const result = spawnSync("bash", [script, gitRemoteUrl(repo), "main"], {
    stdio: "inherit",
    env: { ...process.env, ...(await github.gitAuthEnv()), DEMO_REPO_GUARD: repo },
  });
  if (result.status !== 0) {
    console.error(`build-history.sh exited with ${result.status ?? result.signal}`);
    process.exit(1);
  }
  console.log(`${repo} is at the buggy ${release} commit with no open PRs.`);
}
