// Runs the real Claude fixer once on the fixture alert against GITHUB_REPO and prints timings.
import { loadConfig } from "../src/config";
import { FakeRunbooks } from "../src/fakes";
import { createClaudeFixer } from "../src/fixer";
import { loadFixtureAlert } from "../src/sentry";

const config = loadConfig({
  SENTRY_WEBHOOK_SECRET: "unused",
  HUD_TOKEN: "unused-by-live-fix-0123456789abcdef",
  ...process.env,
});
if (!config.anthropic || !config.github) {
  console.error("live-fix needs the ANTHROPIC_* and GITHUB_* groups in oncall-hud/.env.");
  process.exit(1);
}
const started = Date.now();
const elapsed = () => `${String(Date.now() - started).padStart(6)} ms`;
const fixer = createClaudeFixer(config.anthropic, config.github, new FakeRunbooks(), (message) =>
  console.log(`${elapsed()}  log  ${message}`),
);
try {
  const diagnosis = await fixer.diagnose(loadFixtureAlert(), (step) =>
    console.log(`${elapsed()}  ${step.id.padEnd(7)} ${step.status.padEnd(7)} ${step.label}`),
  );
  console.log(JSON.stringify(diagnosis, null, 2));
  console.log(`total ${((Date.now() - started) / 1000).toFixed(1)} s`);
} catch (error) {
  console.error(`${elapsed()}  FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await fixer.releaseAll();
}
