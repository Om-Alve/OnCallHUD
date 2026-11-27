// The agent's limits and the repositories it works on, through the workshop's diagnosis: the demo
// app with its policy file, a Python package, a malformed policy, and the turn and time limits.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlertFacts, Incident } from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkContext } from "../workshop";
import type { Model } from "./agent";
import { ClaudeWorkshop, type PullRequestOpener } from "./claude-workshop";
import {
  bareRepo,
  call,
  demoBareRepo,
  git,
  PYTHON_REPO,
  policyFile,
  removeTestRepos,
  ScriptedModel,
  TINY_REPO,
} from "./testing";

const ALERT: AlertFacts = {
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

function incident(alert: AlertFacts = ALERT): Incident {
  return {
    incidentId: "INC-204",
    service: alert.service,
    severity: "P1",
    repository: "acme/demo",
    groupKey: `issue:${alert.issueId}`,
    issues: [
      {
        issueId: alert.issueId,
        title: alert.title,
        culprit: alert.culprit,
        url: alert.issueUrl,
        level: alert.level,
        events: 1,
        firstSeenAt: 0,
        lastSeenAt: 0,
      },
    ],
    errorRateSeries: [],
    openedAt: 0,
    stage: { phase: "diagnosing", startedAt: 0, steps: [] },
  };
}

const SUBMIT = call("submit", {
  rootCauseOneLiner: "Empty cart read in checkout.ts:70",
  proposedFixOneLiner: "No first item -> promotion 0",
  prTitle: "Skip the first-item promotion for empty carts",
  prSummary: "- guard the empty cart",
});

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

const workshops: ClaudeWorkshop[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(workshops.splice(0).map((workshop) => workshop.releaseAll()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTestRepos();
});

function setup(input: { remote: string; model: Model; maxTurns?: number; budgetMs?: number }) {
  const parentDir = mkdtempSync(join(tmpdir(), "oncall-repos-test-"));
  dirs.push(parentDir);
  const opener = new FakeOpener();
  const workshop = new ClaudeWorkshop({
    model: input.model,
    pullRequests: opener,
    remoteUrl: input.remote,
    workspace: { gitEnv: async () => ({}), parentDir },
    maxTurns: input.maxTurns ?? 4,
    budgetMs: input.budgetMs ?? 60_000,
    branchSuffix: () => "abc123",
    log: () => {},
  });
  workshops.push(workshop);
  return { workshop, opener };
}

function context(): { ctx: WorkContext; steps: string[] } {
  const steps: string[] = [];
  return {
    ctx: {
      signal: new AbortController().signal,
      onStep: (step) => steps.push(`${step.id} ${step.status} ${step.label}`),
      beforePush: () => {},
    },
    steps,
  };
}

describe("diagnosing the demo app", () => {
  it("fixes it under its policy file, pushes one commit and opens a Draft PR", async (test) => {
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
    const { workshop, opener } = setup({ remote, model });
    const { ctx } = context();
    let diagnosed: Awaited<ReturnType<ClaudeWorkshop["diagnose"]>>;
    try {
      diagnosed = await workshop.diagnose({ incident: incident(), alert: ALERT }, ctx);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("npm ci failed")) {
        console.warn(
          `SKIPPED: the npm cache cannot install checkout-api offline (${error.message})`,
        );
        test.skip();
      }
      throw error;
    }

    const branch = "oncall/fix-7867363950-abc123";
    expect(diagnosed.rootCause).toBe("Empty cart read in checkout.ts:70");
    expect(diagnosed.fix).toMatchObject({
      summary: "No first item -> promotion 0",
      pullRequest: { number: 42, branch, status: "DRAFT" },
      tests: { kind: "counted", command: "npm test", passed: 18, total: 18 },
    });
    expect(diagnosed.fix?.pullRequest.headSha).toBe(git(["rev-parse", branch], remote).trim());
    expect(git(["rev-list", "--count", `main..${branch}`], remote).trim()).toBe("1");
    expect(opener.opened.map((pr) => [pr.branch, pr.base, pr.title])).toEqual([
      [branch, "main", "Skip the first-item promotion for empty carts"],
    ]);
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
  }, 60_000);

  it("names the commit that wrote the empty-cart crash and reverts it, release untouched", async (test) => {
    const remote = demoBareRepo();
    expect(git(["log", "--format=%s", "main"], remote).trim().split("\n")).toEqual([
      "Release 2.14.3",
      "Add first-item promotion",
      "Let clients change a line's quantity",
      "Release 2.14.2",
    ]);
    const promotion = git(["rev-parse", "main~1"], remote).trim();
    const model = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/checkout.ts",
          old: "if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
          new: "if (!first || first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;",
        }),
        call("write_file", {
          path: "test/empty-cart.test.ts",
          content:
            'import assert from "node:assert/strict";\nimport { it } from "node:test";\nimport { priceCart } from "../src/checkout.ts";\n\nit("prices an empty cart", () => {\n  assert.equal(priceCart({ id: "c", items: [] }).promotion, 0);\n});\n',
        }),
        call("run_tests"),
        call("submit", {
          rootCauseOneLiner: "Empty cart read in checkout.ts:70",
          proposedFixOneLiner: "No first item -> promotion 0",
          prTitle: "Skip the first-item promotion for empty carts",
          prSummary: "- guard the empty cart",
          suspectCommit: promotion.slice(0, 7),
        }),
      ],
    ]);
    const { workshop, opener } = setup({ remote, model });
    let diagnosed: Awaited<ReturnType<ClaudeWorkshop["diagnose"]>>;
    try {
      diagnosed = await workshop.diagnose({ incident: incident(), alert: ALERT }, context().ctx);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("npm ci failed")) {
        console.warn(
          `SKIPPED: the npm cache cannot install checkout-api offline (${error.message})`,
        );
        test.skip();
      }
      throw error;
    }
    expect(diagnosed.suspectCommit).toEqual({
      sha: promotion,
      subject: "Add first-item promotion",
    });

    // The revert takes out the promotion and its tests, and leaves the version bump alone.
    const revert = await workshop.prepare(
      { incident: incident(), proposal: "revert", revertOf: promotion },
      context().ctx,
    );
    expect(revert).toMatchObject({
      summary: `Revert ${promotion.slice(0, 7)} Add first-item promotion`,
      tests: { kind: "counted", command: "npm test", passed: 15, total: 15 },
    });
    const branch = revert.pullRequest.branch;
    expect(git(["diff", "--name-only", "main", branch], remote).trim().split("\n").sort()).toEqual([
      "src/checkout.ts",
      "test/checkout.test.ts",
      "test/http.test.ts",
    ]);
    expect(opener.opened.map((pr) => pr.branch)).toEqual([
      diagnosed.fix?.pullRequest.branch,
      branch,
    ]);
  }, 90_000);

  it("refuses to touch the protected instrumentation file", async () => {
    const remote = demoBareRepo();
    const model = new ScriptedModel([
      [call("write_file", { path: "src/instrument.ts", content: "export {};\n" })],
    ]);
    const { workshop } = setup({ remote, model, maxTurns: 2 });
    await expect(
      workshop.diagnose({ incident: incident(), alert: ALERT }, context().ctx),
    ).rejects.toThrow("Agent gave up");
    expect(model.resultsAfter(0)).toEqual([
      {
        content:
          "rejected: src/instrument.ts may not be changed: .oncall-hud.json protects src/instrument.ts",
        isError: true,
      },
    ]);
  }, 30_000);
});

describe("the agent's limits", () => {
  it("rejects with a one-line reason when the turn limit is reached", async () => {
    const remote = bareRepo(TINY_REPO);
    const model = new ScriptedModel([[call("read_file", { path: "src/first.mjs" })]]);
    const { workshop, opener } = setup({ remote, model, maxTurns: 2 });
    await expect(
      workshop.diagnose({ incident: incident(), alert: ALERT }, context().ctx),
    ).rejects.toThrow(new Error("Agent gave up: no accepted fix after 2 model turns"));
    expect(model.requests).toHaveLength(2);
    expect(opener.opened).toEqual([]);
  });

  it("rejects with a one-line reason when the wall-clock budget runs out", async () => {
    const remote = bareRepo(TINY_REPO);
    const hanging: Model = {
      next: ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    };
    const { workshop } = setup({ remote, model: hanging, budgetMs: 600 });
    await expect(
      workshop.diagnose({ incident: incident(), alert: ALERT }, context().ctx),
    ).rejects.toThrow("Agent ran out of its 0.6s budget");
  });

  it("fails with the policy file's problem instead of falling back to npm", async () => {
    const remote = bareRepo({
      ...TINY_REPO,
      ".oncall-hud.json": policyFile({ test: { command: ["npm", "test"] } }),
    });
    const model = new ScriptedModel([[call("run_tests")]]);
    const { workshop, opener } = setup({ remote, model });
    await expect(
      workshop.diagnose({ incident: incident(), alert: ALERT }, context().ctx),
    ).rejects.toThrow(
      new Error(
        '.oncall-hud.json on main is invalid: test.report: Invalid option: expected one of "tap"|"unittest"|"go-test"|"vitest"|"exit-code"',
      ),
    );
    expect(model.requests).toEqual([]);
    expect(opener.opened).toEqual([]);
  });
});

const hasPython = spawnSync("python3", ["--version"]).status === 0;

describe("repositories that are not npm projects", () => {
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
      const { workshop, opener } = setup({ remote, model });
      const { ctx, steps } = context();
      const alert: AlertFacts = {
        ...ALERT,
        stack: [{ file: "/srv/pricing/cart.py", line: 2, function: "first_price", inApp: true }],
      };
      const diagnosed = await workshop.diagnose({ incident: incident(alert), alert }, ctx);
      const command = "python3 -m unittest discover -s tests -t .";
      expect(diagnosed.fix?.tests).toEqual({ kind: "counted", command, passed: 2, total: 2 });
      expect(diagnosed.fix?.pullRequest.detail?.files).toEqual([
        { path: "pricing/cart.py", additions: 1, deletions: 1 },
        { path: "tests/test_cart.py", additions: 3, deletions: 0 },
      ]);
      expect(steps.at(-1)).toBe("fix done Draft PR #42 · tests 2/2 ✓");
      expect(opener.opened[0]?.body).toContain(`2/2 passed (\`${command}\``);
      const first = model.requests[0]?.[0]?.content;
      expect(typeof first === "string" && first).toContain("Crash location: pricing/cart.py:2");
      expect(typeof first === "string" && first).toContain(`- run_tests runs \`${command}\`.`);
    },
    30_000,
  );
});
