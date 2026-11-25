// Puts GITHUB_REPO back to the buggy 2.14.3 commit: rebuilds main with build-history.sh,
// closes every open PR and deletes every branch except main. Safe to run twice.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GitHubSourceControl, gitAuthEnv, gitRemoteUrl } from "../src/github";

const repo = process.env.GITHUB_REPO;
const token = process.env.GITHUB_TOKEN;
if (!repo || !token) {
  console.error("demo:reset needs GITHUB_REPO and GITHUB_TOKEN in oncall-hud/.env; nothing done.");
  process.exit(1);
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error(`GITHUB_REPO must look like owner/name, got ${repo}; nothing done.`);
  process.exit(1);
}

const github = new GitHubSourceControl({ repo, token, acceptMode: "merge" });

for (const pull of await github.listOpenPullRequests()) {
  await github.closePullRequest(
    {
      number: pull.number,
      url: "",
      branch: pull.branch,
      testsPassed: 0,
      testsTotal: 0,
      status: "DRAFT",
    },
    "Closed by `pnpm demo:reset`.",
  );
  console.log(`closed PR #${pull.number} (${pull.branch})`);
}

for (const branch of await github.listBranches()) {
  if (branch === "main") continue;
  await github.deleteBranch(branch);
  console.log(`deleted branch ${branch}`);
}

const script = fileURLToPath(
  new URL("../../../demo/checkout-api/scripts/build-history.sh", import.meta.url),
);
const result = spawnSync("bash", [script, gitRemoteUrl(repo), "main"], {
  stdio: "inherit",
  env: { ...process.env, ...gitAuthEnv(token), DEMO_REPO_GUARD: repo },
});
if (result.status !== 0) {
  console.error(`build-history.sh exited with ${result.status ?? result.signal}`);
  process.exit(1);
}
console.log(`${repo} is at the buggy 2.14.3 commit with no open PRs.`);
