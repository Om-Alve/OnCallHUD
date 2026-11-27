import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Incident, ProgressStep } from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { buildPorts } from "../compose";
import { loadConfig } from "../config";
import { FakeFixer, FakeRunbooks } from "../fakes";
import type { Alert } from "../ports";
import { ClaudeFixer, type PullRequestOpener } from "./claude-fixer";
import {
  bareRepo,
  call,
  demoBareRepo,
  git,
  PYTHON_REPO,
  policyFile,
  removeTestRepos,
  ScriptedModel,
  SHELL_REPO,
  TINY_REPO,
} from "./testing";

const ALERT: Alert = {
  issueId: "7867363950",
  service: "checkout-api",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "POST /checkout",
  issueUrl: "https://none-w04.sentry.io/issues/7867363950/",
  level: "error",
  stack: [
    { file: "/srv/app/src/checkout.ts", line: 70, function: "firstItemPromotion", inApp: true },
    { file: "/srv/app/src/checkout.ts", line: 76, function: "priceCart", inApp: true },
    { file: "node:diagnostics_channel", line: 177, function: "run", inApp: false },
  ],
};

class FakeOpener implements PullRequestOpener {
  readonly opened: { branch: string; title: string; body: string; base?: string }[] = [];
  async openDraftPullRequest(input: {
    branch: string;
    title: string;
    body: string;
    base?: string;
  }) {
    this.opened.push(input);
    return { number: 42, url: "https://github.com/acme/demo/pull/42", branch: input.branch };
  }
}

const fixers: ClaudeFixer[] = [];
afterEach(async () => {
  await Promise.all(fixers.splice(0).map((fixer) => fixer.releaseAll()));
  removeTestRepos();
});

function fixer(input: {
  remote: string;
  model: ScriptedModel | ClaudeFixerModel;
  maxTurns?: number;
  budgetMs?: number;
  parentDir?: string;
}) {
  const opener = new FakeOpener();
  const created = new ClaudeFixer({
    model: input.model,
    runbooks: new FakeRunbooks(),
    pullRequests: opener,
    remoteUrl: input.remote,
    workspace: {
      gitEnv: async () => ({}),
      ...(input.parentDir ? { parentDir: input.parentDir } : {}),
    },
    maxTurns: input.maxTurns ?? 4,
    budgetMs: input.budgetMs ?? 60_000,
    branchSuffix: () => "abc123",
  });
  fixers.push(created);
  return { fixer: created, opener };
}

type ClaudeFixerModel = ConstructorParameters<typeof ClaudeFixer>[0]["model"];

const SUBMIT = call("submit", {
  rootCauseOneLiner: "Empty cart read in checkout.ts:70",
  proposedFixOneLiner: "No first item -> promotion 0",
  prTitle: "Skip the first-item promotion for empty carts",
  prSummary: "- guard the empty cart",
});

describe("ClaudeFixer.diagnose", () => {
  it("fixes the demo repo, pushes one commit and opens a draft PR", async (context) => {
    const remote = demoBareRepo();
    const model = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/checkout.ts",
          old: "if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
          new: "if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
        }),
        call("write_file", {
          path: "test/empty-cart.test.ts",
          content: [
            'import assert from "node:assert/strict";',
            'import { it } from "node:test";',
            'import { priceCart } from "../src/checkout.ts";',
            "",
            'it("prices an empty cart without a promotion", () => {',
            '  assert.equal(priceCart({ id: "c", items: [] }).promotion, 0);',
            "});",
            "",
          ].join("\n"),
        }),
        call("run_tests"),
        SUBMIT,
      ],
    ]);
    const { fixer: claude, opener } = fixer({ remote, model });
    const steps: ProgressStep[] = [];
    let diagnosis: Awaited<ReturnType<ClaudeFixer["diagnose"]>>;
    try {
      diagnosis = await claude.diagnose(ALERT, (step) => steps.push(step));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("npm ci failed")) {
        console.warn(
          `SKIPPED happy path: the npm cache cannot install checkout-api offline (${error.message})`,
        );
        context.skip();
      }
      throw error;
    }

    expect(diagnosis).toEqual({
      rootCauseOneLiner: "Empty cart read in checkout.ts:70",
      proposedFixOneLiner: "No first item -> promotion 0",
      pullRequest: {
        number: 42,
        url: "https://github.com/acme/demo/pull/42",
        branch: "oncall/fix-7867363950-abc123",
        testsPassed: 17,
        testsTotal: 17,
        status: "DRAFT",
        // The commit the agent pushed, which is the tree its last run_tests passed on.
        headSha: git(["rev-parse", "oncall/fix-7867363950-abc123"], remote).trim(),
        detail: {
          title: "Skip the first-item promotion for empty carts",
          files: [
            { path: "src/checkout.ts", additions: 1, deletions: 1 },
            { path: "test/empty-cart.test.ts", additions: 7, deletions: 0 },
          ],
          lines: [
            "src/checkout.ts +1 -1",
            "@@ line 67",
            " ",
            " export function firstItemPromotion(cart: Cart): number {",
            "   const first = cart.items[0];",
            "-  if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
            "+  if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
            "   return Math.round((first.price * FIRST_ITEM_PROMO_PERCENT) / 100);",
            " }",
            " ",
            "test/empty-cart.test.ts +7 -0",
            "@@ line 1",
            '+import assert from "node:assert/strict";',
            '+import { it } from "node:test";',
            '+import { priceCart } from "../src/checkout.ts";',
            "+",
            '+it("prices an empty cart without a promotion", () => {',
            '+  assert.equal(priceCart({ id: "c", items: [] }).promotion, 0);',
            "+});",
          ],
          omittedLines: 0,
        },
      },
      matchedRunbook: {
        title: "Null Cart Guard",
        notionPageId: "fake-runbook-4",
        steps: [
          "Confirm errors started with the last deploy",
          "Guard empty cart and return 400",
          "Watch the error rate return to baseline",
        ],
        checkedSteps: [],
      },
    });
    expect(steps.map((s) => `${s.id} ${s.status} ${s.label}`)).toEqual([
      "trace running Pulling stack trace",
      "trace done Pulled stack trace (checkout.ts:70)",
      "runbook running Searching runbooks",
      "runbook done Matched runbook (Null Cart Guard)",
      "fix running Claude drafting fix & running tests...",
      "fix done Draft PR #42 · tests 17/17 ✓",
    ]);
    expect(git(["rev-list", "--count", "main..oncall/fix-7867363950-abc123"], remote).trim()).toBe(
      "1",
    );
    expect(
      git(["log", "-1", "--format=%an <%ae>|%s", "oncall/fix-7867363950-abc123"], remote).trim(),
    ).toBe(
      "OnCall HUD Agent <oncall-hud-agent@users.noreply.github.com>|Skip the first-item promotion for empty carts",
    );
    expect(opener.opened.map((pr) => [pr.branch, pr.base, pr.title])).toEqual([
      ["oncall/fix-7867363950-abc123", "main", "Skip the first-item promotion for empty carts"],
    ]);
    expect(opener.opened[0]?.body).toContain("**Tests:** 17/17 passed");
    expect(opener.opened[0]?.body).toContain("https://none-w04.sentry.io/issues/7867363950/");
    const first = model.requests[0]?.[0]?.content;
    expect(typeof first === "string" && first).toContain("Crash location: src/checkout.ts:70");
    expect(typeof first === "string" && first).toContain(
      [
        "Repository rules (from .oncall-hud.json on main):",
        "- run_tests runs `npm test`.",
        "- You may not edit: src/instrument.ts, tsconfig.json, .github.",
        "- The whole change, tests included, may touch at most 4 files and 80 changed lines.",
      ].join("\n"),
    );
  }, 30_000);

  it("refuses to touch the demo's protected instrumentation file", async () => {
    const remote = demoBareRepo();
    const model = new ScriptedModel([
      [call("write_file", { path: "src/instrument.ts", content: "export {};\n" })],
    ]);
    const { fixer: claude } = fixer({ remote, model, maxTurns: 2 });
    await expect(claude.diagnose(ALERT, () => {})).rejects.toThrow("Agent gave up");
    expect(model.resultsAfter(0)).toEqual([
      {
        content:
          "rejected: src/instrument.ts may not be changed: .oncall-hud.json protects src/instrument.ts",
        isError: true,
      },
    ]);
  }, 30_000);

  it("rejects with a one-line reason when the turn limit is reached", async () => {
    const remote = bareRepo(TINY_REPO);
    const model = new ScriptedModel([[call("read_file", { path: "src/first.mjs" })]]);
    const { fixer: claude, opener } = fixer({ remote, model, maxTurns: 2 });
    await expect(claude.diagnose(ALERT, () => {})).rejects.toThrow(
      new Error("Agent gave up: no accepted fix after 2 model turns"),
    );
    expect(model.requests).toHaveLength(2);
    expect(opener.opened).toEqual([]);
  });

  it("rejects with a one-line reason when the wall-clock budget runs out", async () => {
    const remote = bareRepo(TINY_REPO);
    const hanging: ClaudeFixerModel = {
      next: ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    };
    const { fixer: claude } = fixer({ remote, model: hanging, budgetMs: 600 });
    await expect(claude.diagnose(ALERT, () => {})).rejects.toThrow(
      "Agent ran out of its 0.6s budget",
    );
  });
});

const hasPython = spawnSync("python3", ["--version"]).status === 0;

describe("ClaudeFixer.diagnose on repositories that are not npm projects", () => {
  it.skipIf(!hasPython)(
    "fixes a Python package tested with unittest",
    async () => {
      const remote = bareRepo(PYTHON_REPO);
      const model = new ScriptedModel([
        [
          call("replace_in_file", {
            path: "pricing/cart.py",
            old: 'return items[0]["price"]',
            new: 'return items[0]["price"] if items else 0',
          }),
          call("replace_in_file", {
            path: "tests/test_cart.py",
            old: '        self.assertEqual(first_price([{"price": 5}]), 5)\n',
            new: '        self.assertEqual(first_price([{"price": 5}]), 5)\n\n    def test_empty_cart_is_free(self):\n        self.assertEqual(first_price([]), 0)\n',
          }),
          call("run_tests"),
          SUBMIT,
        ],
      ]);
      const { fixer: claude, opener } = fixer({ remote, model });
      const steps: string[] = [];
      const diagnosis = await claude.diagnose(
        {
          ...ALERT,
          stack: [{ file: "/srv/pricing/cart.py", line: 2, function: "first_price", inApp: true }],
        },
        (step) => steps.push(`${step.status} ${step.label}`),
      );
      expect(diagnosis.pullRequest).toMatchObject({ testsPassed: 2, testsTotal: 2 });
      expect(diagnosis.pullRequest.detail?.files).toEqual([
        { path: "pricing/cart.py", additions: 1, deletions: 1 },
        { path: "tests/test_cart.py", additions: 3, deletions: 0 },
      ]);
      expect(steps.at(-1)).toBe("done Draft PR #42 · tests 2/2 ✓");
      expect(opener.opened[0]?.body).toContain(
        "**Tests:** 2/2 passed (`python3 -m unittest discover -s tests -t .`, run by the agent after its last edit)",
      );
      const first = model.requests[0]?.[0]?.content;
      expect(typeof first === "string" && first).toContain("Crash location: pricing/cart.py:2");
      expect(typeof first === "string" && first).toContain(
        "- run_tests runs `python3 -m unittest discover -s tests -t .`.",
      );
    },
    30_000,
  );

  it("fixes a shell project whose test script gives only an exit code, once a test file changed", async () => {
    const remote = bareRepo(SHELL_REPO);
    const fix = call("replace_in_file", {
      path: "lib/greet.sh",
      old: '"$1"',
      new: '"${1:-there}"',
    });
    const addTest = call("write_file", {
      path: "tests/empty_name_test.sh",
      content:
        '. ./lib/greet.sh\n[ "$(greet)" = "Hello, there!" ] || { echo "empty name"; exit 1; }\n',
    });
    const model = new ScriptedModel([
      [call("write_file", { path: "run-tests.sh", content: "exit 0\n" })],
      [fix, call("run_tests"), SUBMIT],
      [addTest, call("run_tests"), SUBMIT],
    ]);
    const { fixer: claude, opener } = fixer({ remote, model });
    const steps: string[] = [];
    const diagnosis = await claude.diagnose({ ...ALERT, stack: [] }, (step) =>
      steps.push(`${step.status} ${step.label}`),
    );
    expect(model.resultsAfter(0)).toEqual([
      {
        content:
          "rejected: run-tests.sh may not be changed: it holds the rules or commands the tests run with",
        isError: true,
      },
    ]);
    expect(model.resultsAfter(1)).toEqual([
      { content: "replaced 1 occurrence in lib/greet.sh", isError: false },
      { content: "passed (the runner gives no test count)", isError: false },
      {
        content:
          "submit rejected: no test file differs from main; the test runner gives no count, so add the regression test to a test file",
        isError: true,
      },
    ]);
    expect(diagnosis.pullRequest).toMatchObject({ testsPassed: 0, testsTotal: 0 });
    expect(steps.at(-1)).toBe("done Draft PR #42 · tests pass ✓ (not counted)");
    expect(opener.opened[0]?.body).toContain(
      "**Tests:** passed (`sh run-tests.sh`, run by the agent after its last edit; its output gives no test count)",
    );
  }, 30_000);

  it("fails the incident with the policy file's problem instead of falling back to npm", async () => {
    const remote = bareRepo({
      ...TINY_REPO,
      ".oncall-hud.json": policyFile({ test: { command: ["npm", "test"] } }),
    });
    const model = new ScriptedModel([[call("run_tests")]]);
    const { fixer: claude, opener } = fixer({ remote, model });
    await expect(claude.diagnose(ALERT, () => {})).rejects.toThrow(
      new Error(
        '.oncall-hud.json on main is invalid: test.report: Invalid option: expected one of "tap"|"unittest"|"go-test"|"vitest"|"exit-code"',
      ),
    );
    expect(model.requests).toEqual([]);
    expect(opener.opened).toEqual([]);
  });
});

describe("ClaudeFixer.tweak", () => {
  it("pushes a second commit to the same PR branch and keeps the runbook", async () => {
    const remote = bareRepo(TINY_REPO);
    const model = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/first.mjs",
          old: "return items[0].price;",
          new: "return items[0]?.price ?? 0;",
        }),
        call("write_file", {
          path: "test/empty.test.mjs",
          content:
            'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { firstPrice } from "../src/first.mjs";\n\ntest("empty", () => assert.equal(firstPrice([]), 0));\n',
        }),
        call("run_tests"),
        SUBMIT,
      ],
      [
        call("replace_in_file", {
          path: "src/first.mjs",
          old: "return items[0]?.price ?? 0;",
          new: 'if (items.length === 0) console.warn("empty items");\n  return items[0]?.price ?? 0;',
        }),
        call("run_tests"),
        call("submit", { ...SUBMIT.input, proposedFixOneLiner: "Warn, then default price to 0" }),
      ],
    ]);
    const parentDir = mkdtempSync(join(tmpdir(), "oncall-fixer-test-"));
    const { fixer: claude } = fixer({ remote, model, parentDir });
    const diagnosis = await claude.diagnose(
      { ...ALERT, title: "TypeError: reading 'price'", stack: [] },
      () => {},
    );
    const incident: Incident = {
      incidentId: "INC-204",
      service: "tiny",
      severity: "P1",
      sentryIssueUrl: ALERT.issueUrl,
      errorRateSeries: [],
      openedAt: 0,
      phase: "tweaking",
      diagnosis,
      instruction: "Also log a warning",
    };
    const steps: string[] = [];
    const tweaked = await claude.tweak(incident, "Also log a warning", (step) =>
      steps.push(`${step.status} ${step.label}`),
    );
    expect(tweaked).toEqual({
      ...diagnosis,
      proposedFixOneLiner: "Warn, then default price to 0",
      pullRequest: {
        ...diagnosis.pullRequest,
        testsPassed: 2,
        testsTotal: 2,
        headSha: git(["rev-parse", "oncall/fix-7867363950-abc123"], remote).trim(),
        detail: {
          title: "Skip the first-item promotion for empty carts",
          files: [
            { path: "src/first.mjs", additions: 2, deletions: 1 },
            { path: "test/empty.test.mjs", additions: 5, deletions: 0 },
          ],
          lines: [
            "src/first.mjs +2 -1",
            "@@ line 1",
            " export function firstPrice(items) {",
            "-  return items[0].price;",
            '+  if (items.length === 0) console.warn("empty items");',
            "+  return items[0]?.price ?? 0;",
            " }",
            "test/empty.test.mjs +5 -0",
            "@@ line 1",
            '+import assert from "node:assert/strict";',
            '+import { test } from "node:test";',
            '+import { firstPrice } from "../src/first.mjs";',
            "+",
            '+test("empty", () => assert.equal(firstPrice([]), 0));',
          ],
          omittedLines: 0,
        },
      },
    });
    expect(steps).toEqual([
      "running Claude revising the fix...",
      "done Updated PR #42 · tests 2/2 ✓",
    ]);
    expect(git(["rev-list", "--count", "main..oncall/fix-7867363950-abc123"], remote).trim()).toBe(
      "2",
    );
    expect(tweaked.pullRequest.headSha).not.toBe(diagnosis.pullRequest.headSha);
    const tweakPrompt = model.requests[1]?.[0]?.content;
    expect(typeof tweakPrompt === "string" && tweakPrompt).toContain(
      'Revision requested by the on-call engineer: "Also log a warning"',
    );

    expect(readdirSync(parentDir)).toHaveLength(1);
    const { instruction: _, ...rest } = incident;
    await claude.release({ ...rest, phase: "resolved", resolvedAt: 1, diagnosis: tweaked });
    expect(readdirSync(parentDir)).toEqual([]);
    rmSync(parentDir, { recursive: true, force: true });
  }, 30_000);
});

describe("Claude fixer wiring", () => {
  const github = { GITHUB_REPO: "acme/demo", GITHUB_TOKEN: "t" };
  const anthropic = { ANTHROPIC_API_KEY: "k", ANTHROPIC_MODEL: "claude-opus-5-5" };

  it("uses the Claude fixer when the anthropic and github groups are set", () => {
    const logged: string[] = [];
    const ports = buildPorts(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        HUD_TOKEN: "0123456789abcdef0123456789abcdef",
        ...github,
        ...anthropic,
      }),
      (message) => logged.push(message),
    );
    expect(ports.fixer).toBeInstanceOf(ClaudeFixer);
    expect(logged[0]).toContain("fixer=claude sourceControl=github");
  });

  it("keeps the fake fixer without GitHub, since the agent needs somewhere to open the PR", () => {
    const ports = buildPorts(
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        HUD_TOKEN: "0123456789abcdef0123456789abcdef",
        ...anthropic,
      }),
      () => {},
    );
    expect(ports.fixer).toBeInstanceOf(FakeFixer);
  });

  it("refuses to start with half the anthropic group, naming the missing variable", () => {
    expect(() =>
      loadConfig({
        SENTRY_WEBHOOK_SECRET: "x",
        HUD_TOKEN: "0123456789abcdef0123456789abcdef",
        ANTHROPIC_MODEL: "claude-opus-5-5",
      }),
    ).toThrow("ANTHROPIC_API_KEY is required when ANTHROPIC_MODEL is set.");
  });
});
