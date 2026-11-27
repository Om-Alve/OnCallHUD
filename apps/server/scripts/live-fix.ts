// Runs the real workshop's diagnosis once on the fixture alert against GITHUB_REPO and prints timings.
import { loadConfig } from "../src/config";
import { createWorkshop } from "../src/fixer";
import { GitHubSourceControl } from "../src/github";
import { sampleQueued } from "../src/samples";
import { loadFixtureAlert } from "../src/sentry";

const config = loadConfig({
  SENTRY_WEBHOOK_SECRET: "unused",
  OWNER_SECRET: "unused-by-live-fix-0123456789abcdef",
  ...process.env,
});
if (!config.anthropic || !config.github) {
  console.error("live-fix needs the ANTHROPIC_* and GITHUB_* groups in oncall-hud/.env.");
  process.exit(1);
}
const started = Date.now();
const elapsed = () => `${String(Date.now() - started).padStart(6)} ms`;
const github = new GitHubSourceControl(config.github);
const workshop = createWorkshop(
  { anthropic: config.anthropic, github: config.github },
  { github, log: (message) => console.log(`${elapsed()}  log  ${message}`) },
);
const alert = loadFixtureAlert();
try {
  const queued = sampleQueued(alert, started, "INC-LIVE");
  const incident = {
    ...queued,
    repository: config.github.repo,
    main: { sha: await github.mainHead() },
    stage: { phase: "diagnosing" as const, startedAt: started, steps: [] },
  };
  const diagnosed = await workshop.diagnose(
    { incident, alert },
    {
      signal: new AbortController().signal,
      onStep: (step) =>
        console.log(`${elapsed()}  ${step.id.padEnd(7)} ${step.status.padEnd(7)} ${step.label}`),
      beforePush: ({ branch, headSha }) =>
        console.log(`${elapsed()}  pushing ${headSha.slice(0, 7)} to ${branch}`),
    },
  );
  console.log(JSON.stringify(diagnosed, null, 2));
  console.log(`total ${((Date.now() - started) / 1000).toFixed(1)} s`);
} catch (error) {
  console.error(`${elapsed()}  FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await workshop.releaseAll();
}
