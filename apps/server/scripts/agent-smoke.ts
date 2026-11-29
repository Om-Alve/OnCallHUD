// Runs the real workshop's diagnosis once with the real model from .env on a local bare copy of the
// demo repository: nothing is pushed to GitHub and no PR is opened. Writes artifacts/agent/smoke.json.
// Usage: pnpm --filter @oncall-hud/server agent:smoke [--crash checkout|currency]
//   checkout  the recorded Sentry alert, the empty-cart crash (the default)
//   currency  the crash in tax whose cause is in src/carts.ts, outside the stack trace
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AlertFacts } from "@oncall-hud/protocol";
import { loadConfig } from "../src/config";
import { claudeModel } from "../src/fixer/claude-model";
import { ClaudeWorkshop, type PullRequestOpener } from "../src/fixer/claude-workshop";
import { demoBareRepo, removeTestRepos } from "../src/fixer/testing";
import { sampleQueued } from "../src/samples";
import { loadFixtureAlert } from "../src/sentry";

const config = loadConfig({
  SENTRY_WEBHOOK_SECRET: "unused",
  OWNER_SECRET: "unused-by-agent-smoke-0123456789abcdef",
  ...process.env,
});
if (!config.anthropic) {
  console.error("agent:smoke needs the ANTHROPIC_* group in oncall-hud/.env.");
  process.exit(1);
}

const opened: { branch: string; title: string; body: string }[] = [];
const opener: PullRequestOpener = {
  openDraftPullRequest: async (input) => {
    opened.push(input);
    return { number: 1, url: "https://example.invalid/pull/1", branch: input.branch };
  },
};

const started = Date.now();
const elapsed = () => `${String(Date.now() - started).padStart(6)} ms`;
const tokens = { input: 0, cacheRead: 0, output: 0 };
let turns = 0;
const TURN_LINE = /^agent turn (\d+): .* tokens in=(\d+) cached=(\d+) out=(\d+)$/;

const parentDir = mkdtempSync(join(tmpdir(), "oncall-agent-smoke-"));
const workshop = new ClaudeWorkshop({
  model: claudeModel(config.anthropic),
  pullRequests: opener,
  remoteUrl: demoBareRepo(),
  workspace: { gitEnv: async () => ({}), parentDir },
  maxTurns: config.anthropic.maxTurns,
  budgetMs: config.anthropic.budgetMs,
  log: (message) => {
    console.log(`${elapsed()}  log  ${message}`);
    const turn = TURN_LINE.exec(message);
    if (turn) {
      turns = Number(turn[1]);
      tokens.input += Number(turn[2]);
      tokens.cacheRead += Number(turn[3]);
      tokens.output += Number(turn[4]);
    }
  },
});

/** The recorded alert with the frames of the currency crash in place of its own top three. */
function currencyAlert(recorded: AlertFacts): AlertFacts {
  const [top, , , ...library] = recorded.stack ?? [];
  const dir = top?.file.replace(/src\/checkout\.ts$/, "") ?? "/srv/checkout-api/";
  const issueId = "7867364001";
  return {
    ...recorded,
    issueId,
    title: "TypeError: Cannot read properties of undefined (reading 'basisPoints')",
    issueUrl: recorded.issueUrl.replace(recorded.issueId, issueId),
    stack: [
      { file: `${dir}src/checkout.ts`, line: 79, function: "tax", inApp: true },
      { file: `${dir}src/checkout.ts`, line: 94, function: "priceCart", inApp: true },
      { file: `${dir}src/app.ts`, line: 88, function: "<anonymous>", inApp: true },
      ...library,
    ],
  };
}

const { values } = parseArgs({ options: { crash: { type: "string", default: "checkout" } } });
if (values.crash !== "checkout" && values.crash !== "currency") {
  console.error("agent:smoke: --crash is checkout or currency");
  process.exit(1);
}
const alert = values.crash === "currency" ? currencyAlert(loadFixtureAlert()) : loadFixtureAlert();
try {
  const queued = sampleQueued(alert, started, "INC-SMOKE");
  const { main: _fakeMain, ...rest } = queued;
  const diagnosed = await workshop.diagnose(
    {
      incident: { ...rest, stage: { phase: "diagnosing", startedAt: started, steps: [] } },
      alert,
    },
    {
      signal: new AbortController().signal,
      onStep: (step) =>
        console.log(`${elapsed()}  ${step.id.padEnd(7)} ${step.status.padEnd(7)} ${step.label}`),
      beforePush: ({ branch, headSha }) =>
        console.log(`${elapsed()}  pushing ${headSha.slice(0, 7)} to ${branch} (local bare copy)`),
    },
  );
  const wallMs = Date.now() - started;
  const report = {
    cause: diagnosed.rootCause,
    fix: diagnosed.fix?.summary,
    tests: diagnosed.fix?.tests,
    suspectCommit: diagnosed.suspectCommit ?? null,
    turns,
    tokens,
    wallMs,
    diff: diagnosed.fix?.pullRequest.detail?.lines ?? [],
  };
  console.log(JSON.stringify(report, null, 2));
  console.log(
    `total ${(wallMs / 1000).toFixed(1)} s, ${turns} turns, tokens in=${tokens.input} cached=${tokens.cacheRead} out=${tokens.output}`,
  );
  const dir = join(import.meta.dirname, "../../../artifacts/agent");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "smoke.json"), `${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  console.error(`${elapsed()}  FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.error(
    `${turns} turns, tokens in=${tokens.input} cached=${tokens.cacheRead} out=${tokens.output}`,
  );
  process.exitCode = 1;
} finally {
  await workshop.releaseAll();
  rmSync(parentDir, { recursive: true, force: true });
  removeTestRepos();
}
