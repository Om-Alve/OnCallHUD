import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlertFacts, Incident, Proposal } from "@oncall-hud/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkContext } from "../workshop";
import type { Model } from "./agent";
import { ClaudeWorkshop, type PullRequestOpener } from "./claude-workshop";
import { createWorkshop } from "./index";
import {
  bareRepo,
  branches,
  call,
  commitTo,
  git,
  policyFile,
  removeTestRepos,
  ScriptedModel,
  SHELL_REPO,
  type ToolCall,
} from "./testing";

const TEST_COMMAND = "node --test --test-reporter=tap";

interface LedgerRepo {
  remote: string;
  bug: string;
  unrelated: string;
}

/** A node:test project with no install step; its main is: init, the bug, an unrelated commit. */
function ledgerRepo(): LedgerRepo {
  const remote = bareRepo({
    ".oncall-hud.json": policyFile({
      test: { command: TEST_COMMAND.split(" "), report: "tap", timeoutSeconds: 30 },
    }),
    "src/first.mjs": "export function firstPrice(items) {\n  return items[0]?.price ?? 0;\n}\n",
    "src/other.mjs": "export const other = 1;\n",
    "test/first.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";
import { firstPrice } from "../src/first.mjs";

test("reads the first price", () => {
  assert.equal(firstPrice([{ price: 5 }]), 5);
});
`,
  });
  const bug = commitTo(remote, {
    files: {
      "src/first.mjs": "export function firstPrice(items) {\n  return items[0].price;\n}\n",
    },
    message: "Read the first price directly",
  });
  const unrelated = commitTo(remote, {
    files: { "src/other.mjs": "export const other = 2;\n" },
    message: "Bump other",
  });
  return { remote, bug, unrelated };
}

const ALERT: AlertFacts = {
  issueId: "9001",
  service: "ledger",
  title: "TypeError: Cannot read properties of undefined (reading 'price')",
  culprit: "firstPrice",
  issueUrl: "https://sentry.example/issues/9001/",
  level: "error",
  release: "ledger@1.0.0",
  stack: [{ file: "/srv/ledger/src/first.mjs", line: 2, function: "firstPrice", inApp: true }],
};

function incident(stage: Incident["stage"], main?: string): Incident {
  return {
    incidentId: "INC-301",
    service: "ledger",
    severity: "P1",
    repository: "acme/ledger",
    groupKey: "issue:9001",
    issues: [
      {
        issueId: "9001",
        title: ALERT.title,
        culprit: ALERT.culprit,
        url: ALERT.issueUrl,
        level: "error",
        events: 1,
        firstSeenAt: 0,
        lastSeenAt: 0,
      },
    ],
    errorRateSeries: [],
    openedAt: 0,
    ...(main ? { main: { sha: main } } : {}),
    stage,
  };
}

const DIAGNOSING: Incident["stage"] = { phase: "diagnosing", startedAt: 0, steps: [] };

function revising(proposal: Proposal, instruction: string): Incident["stage"] {
  return {
    phase: "ready",
    rootCause: "Empty items read in first.mjs:2",
    fix: { status: "revising", proposal, instruction, via: "voice" },
  };
}

function retesting(proposal: Proposal): Incident["stage"] {
  return { phase: "ready", rootCause: "x", fix: { status: "retesting", proposal } };
}

const FIX_TURN: ToolCall[] = [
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
];

function submit(extra: Record<string, unknown> = {}): ToolCall {
  return call("submit", {
    rootCauseOneLiner: "Empty items read in first.mjs:2",
    proposedFixOneLiner: "No first item -> price 0",
    prTitle: "Price an empty list at 0",
    prSummary: "- guard the empty list",
    ...extra,
  });
}

class FakeOpener implements PullRequestOpener {
  readonly opened: { branch: string; title: string; body: string; base?: string }[] = [];
  async openDraftPullRequest(input: {
    branch: string;
    title: string;
    body: string;
    base?: string;
  }) {
    this.opened.push(input);
    const number = 40 + this.opened.length;
    return { number, url: `https://github.com/acme/ledger/pull/${number}`, branch: input.branch };
  }
}

/** Waits until a model call arrives, then never answers until the call is aborted. */
class HangingModel implements Model {
  called = false;
  next({ signal }: { signal: AbortSignal }) {
    this.called = true;
    return new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  }
}

/** Delegates to whichever model a test puts in place. */
class SwitchModel implements Model {
  constructor(public current: Model) {}
  next(input: Parameters<Model["next"]>[0]) {
    return this.current.next(input);
  }
}

const workshops: ClaudeWorkshop[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(workshops.splice(0).map((workshop) => workshop.releaseAll()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTestRepos();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function setup(remote: string, model: Model, opener = new FakeOpener()) {
  const parentDir = tempDir("oncall-workshop-test-");
  const logged: string[] = [];
  const workshop = new ClaudeWorkshop({
    model,
    pullRequests: opener,
    remoteUrl: remote,
    workspace: { gitEnv: async () => ({}), parentDir },
    maxTurns: 4,
    budgetMs: 60_000,
    branchSuffix: () => "abc123",
    log: (message) => logged.push(message),
  });
  workshops.push(workshop);
  return { workshop, opener, logged, checkouts: () => readdirSync(parentDir) };
}

/** A push as the workshop announced it, with where the branch was on the remote just then. */
interface AnnouncedPush {
  branch: string;
  headSha: string;
  proposal?: Proposal;
  remoteBefore: string | undefined;
}

function context(signal = new AbortController().signal, remote?: string) {
  const steps: string[] = [];
  const pushes: AnnouncedPush[] = [];
  const ctx: WorkContext = {
    signal,
    onStep: (step) => steps.push(`${step.id} ${step.status} ${step.label}`),
    beforePush: (push) => {
      const remoteBefore = remote
        ? git(
            ["for-each-ref", "--format=%(objectname)", `refs/heads/${push.branch}`],
            remote,
          ).trim()
        : "";
      pushes.push({ ...push, remoteBefore: remoteBefore || undefined });
    },
  };
  return { ctx, steps, pushes };
}

function parents(remote: string, ref: string): string[] {
  return git(["rev-list", "--parents", "-n", "1", ref], remote).trim().split(" ").slice(1);
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("ClaudeWorkshop.diagnose", () => {
  it("returns the fix as a tested proposal and the commit that wrote the lines it changes", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const model = new ScriptedModel([[...FIX_TURN, submit({ suspectCommit: bug.slice(0, 7) })]]);
    const { workshop, opener, checkouts } = setup(remote, model);
    const { ctx, steps } = context();

    const diagnosed = await workshop.diagnose(
      { incident: incident(DIAGNOSING, unrelated), alert: ALERT },
      ctx,
    );

    const branch = "oncall/fix-9001-abc123";
    const head = git(["rev-parse", branch], remote).trim();
    expect(diagnosed).toEqual({
      rootCause: "Empty items read in first.mjs:2",
      fix: {
        summary: "No first item -> price 0",
        pullRequest: {
          number: 41,
          url: "https://github.com/acme/ledger/pull/41",
          branch,
          status: "DRAFT",
          headSha: head,
          detail: {
            title: "Price an empty list at 0",
            files: [
              { path: "src/first.mjs", additions: 1, deletions: 1 },
              { path: "test/empty.test.mjs", additions: 5, deletions: 0 },
            ],
            lines: expect.any(Array),
            omittedLines: 0,
          },
        },
        tests: { kind: "counted", command: TEST_COMMAND, passed: 2, total: 2 },
        testedOn: unrelated,
      },
      suspectCommit: { sha: bug, subject: "Read the first price directly" },
    });
    expect(parents(remote, branch)).toEqual([unrelated]);
    expect(steps).toEqual([
      "trace running Pulling stack trace",
      "trace done Pulled stack trace (first.mjs:2)",
      "fix running Claude drafting fix & running tests...",
      `suspect done Suspect commit ${bug.slice(0, 7)} · revert offered`,
      "fix done Draft PR #41 · tests 2/2 ✓",
    ]);
    expect(opener.opened[0]?.body).toContain(
      `**Suspect commit:** ${bug.slice(0, 7)} Read the first price directly`,
    );
    const prompt = model.requests[0]?.[0]?.content;
    expect(typeof prompt === "string" && prompt).toContain(
      `${bug.slice(0, 7)} Read the first price directly | 2:   return items[0].price;`,
    );
    // Kept for a revision or a re-test of the same PR.
    expect(checkouts()).toHaveLength(1);
    await workshop.release("INC-301");
    expect(checkouts()).toEqual([]);
  }, 30_000);

  it.each([
    {
      named: "an unrelated commit on main",
      pick: (repo: LedgerRepo) => repo.unrelated.slice(0, 7),
      why: (sha: string) => `${sha} did not write any line the fix changes`,
    },
    {
      named: "a commit only on another branch",
      pick: (repo: LedgerRepo) =>
        commitTo(repo.remote, { branch: "side", files: { "src/x.mjs": "x\n" }, message: "Side" }),
      why: (sha: string) => `${sha} is not on main`,
    },
    {
      named: "something that is not a sha",
      pick: () => "HEAD~1",
      why: () => '"HEAD~1" is not a commit sha',
    },
  ])(
    "drops $named as the suspect and still returns the fix",
    async ({ pick, why }) => {
      const repo = ledgerRepo();
      const suspect = pick(repo);
      const model = new ScriptedModel([[...FIX_TURN, submit({ suspectCommit: suspect })]]);
      const { workshop, logged } = setup(repo.remote, model);

      const diagnosed = await workshop.diagnose(
        { incident: incident(DIAGNOSING), alert: ALERT },
        context().ctx,
      );

      expect(diagnosed.fix?.pullRequest.number).toBe(41);
      expect(diagnosed.suspectCommit).toBeUndefined();
      expect(logged).toContain(`suspect commit dropped: ${why(suspect)}`);
    },
    30_000,
  );

  it("reports an uncounted test run with its command when the policy reads only the exit code", async () => {
    const remote = bareRepo(SHELL_REPO);
    const model = new ScriptedModel([
      [
        call("replace_in_file", { path: "lib/greet.sh", old: '"$1"', new: `"\${1:-there}"` }),
        call("write_file", {
          path: "tests/empty_name_test.sh",
          content: '. ./lib/greet.sh\n[ "$(greet)" = "Hello, there!" ] || exit 1\n',
        }),
        call("run_tests"),
        submit(),
      ],
    ]);
    const { workshop } = setup(remote, model);
    const diagnosed = await workshop.diagnose(
      { incident: incident(DIAGNOSING), alert: { ...ALERT, stack: [] } },
      context().ctx,
    );
    expect(diagnosed.fix?.tests).toEqual({ kind: "uncounted", command: "sh run-tests.sh" });
  }, 30_000);

  it("leaves no checkout and no branch when aborted while the model works", async () => {
    const { remote } = ledgerRepo();
    const model = new HangingModel();
    const { workshop, opener, checkouts } = setup(remote, model);
    const controller = new AbortController();
    const running = workshop.diagnose(
      { incident: incident(DIAGNOSING), alert: ALERT },
      context(controller.signal).ctx,
    );
    await until(() => model.called);
    controller.abort();

    await expect(running).rejects.toThrow("This operation was aborted");
    expect(checkouts()).toEqual([]);
    expect(branches(remote)).toEqual(["main"]);
    expect(opener.opened).toEqual([]);
  }, 30_000);

  it("stops a running diagnosis and removes its checkout on releaseAll", async () => {
    const { remote } = ledgerRepo();
    const model = new HangingModel();
    const { workshop, checkouts } = setup(remote, model);
    const running = workshop.diagnose(
      { incident: incident(DIAGNOSING), alert: ALERT },
      context().ctx,
    );
    await until(() => model.called);
    const stopped = expect(running).rejects.toThrow("The server is shutting down");
    await workshop.releaseAll();

    await stopped;
    expect(checkouts()).toEqual([]);
  }, 30_000);
});

describe("ClaudeWorkshop.revise", () => {
  async function diagnosed(remote: string, model: SwitchModel, main: string) {
    model.current = new ScriptedModel([[...FIX_TURN, submit()]]);
    const { workshop, checkouts, logged } = setup(remote, model);
    const result = await workshop.diagnose(
      { incident: incident(DIAGNOSING, main), alert: ALERT },
      context().ctx,
    );
    if (!result.fix) throw new Error("no fix");
    return { workshop, checkouts, logged, fix: result.fix };
  }

  it("brings the branch up to main, then revises and re-tests it on the same PR", async () => {
    const repo = ledgerRepo();
    const model = new SwitchModel(new HangingModel());
    const { workshop, fix } = await diagnosed(repo.remote, model, repo.unrelated);
    const moved = commitTo(repo.remote, {
      files: { "src/other.mjs": "export const other = 3;\n" },
      message: "Bump other again",
    });
    const revision = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/first.mjs",
          old: "return items[0]?.price ?? 0;",
          new: 'if (items.length === 0) console.warn("empty items");\n  return items[0]?.price ?? 0;',
        }),
        call("run_tests"),
        submit({ proposedFixOneLiner: "Warn, then price an empty list at 0" }),
      ],
    ]);
    model.current = revision;
    const { ctx, steps } = context();

    const revised = await workshop.revise(
      {
        incident: incident(revising(fix, "Also log a warning"), moved),
        instruction: "Also log a warning",
      },
      ctx,
    );

    const head = git(["rev-parse", fix.pullRequest.branch], repo.remote).trim();
    expect(revised).toEqual({
      summary: "Warn, then price an empty list at 0",
      pullRequest: { ...fix.pullRequest, headSha: head, detail: expect.any(Object) },
      tests: { kind: "counted", command: TEST_COMMAND, passed: 2, total: 2 },
      testedOn: moved,
    });
    // The revision sits on a merge of main into the fix branch.
    const merge = parents(repo.remote, head)[0] ?? "";
    expect(parents(repo.remote, merge)).toEqual([fix.pullRequest.headSha, moved]);
    expect(revised.pullRequest.detail?.files).toEqual([
      { path: "src/first.mjs", additions: 2, deletions: 1 },
      { path: "test/empty.test.mjs", additions: 5, deletions: 0 },
    ]);
    expect(steps).toEqual([
      "fix running Claude revising the fix...",
      "fix done Updated PR #41 · tests 2/2 ✓",
    ]);
    const prompt = revision.requests[0]?.[0]?.content;
    expect(typeof prompt === "string" && prompt).toContain(
      'Revision requested by the on-call engineer: "Also log a warning"',
    );
  }, 30_000);

  it("hands a conflict with main to the agent and refuses a submit that leaves markers", async () => {
    const repo = ledgerRepo();
    const model = new SwitchModel(new HangingModel());
    const { workshop, fix } = await diagnosed(repo.remote, model, repo.unrelated);
    const moved = commitTo(repo.remote, {
      files: {
        "src/first.mjs":
          "export function firstPrice(items) {\n  return items[0].price; // hot path\n}\n",
      },
      message: "Mark the hot path",
    });
    const resolved =
      "export function firstPrice(items) {\n  return items[0]?.price ?? 0; // hot path\n}\n";
    const revision = new ScriptedModel([
      [call("run_tests"), submit()],
      [
        call("write_file", { path: "src/first.mjs", content: resolved }),
        call("run_tests"),
        submit(),
      ],
    ]);
    model.current = revision;

    const revised = await workshop.revise(
      {
        incident: incident(revising(fix, "Keep main's comment"), moved),
        instruction: "Keep main's comment",
      },
      context().ctx,
    );

    expect(revision.resultsAfter(0).at(-1)?.content).toContain(
      "src/first.mjs still holds conflict markers; resolve them",
    );
    expect(parents(repo.remote, revised.pullRequest.headSha)).toEqual([
      fix.pullRequest.headSha,
      moved,
    ]);
    expect(git(["show", `${revised.pullRequest.headSha}:src/first.mjs`], repo.remote)).toBe(
      resolved,
    );
    expect(revised.testedOn).toBe(moved);
    const prompt = revision.requests[0]?.[0]?.content;
    expect(typeof prompt === "string" && prompt).toContain(
      "Main was merged into the fix branch first and conflicted in src/first.mjs.",
    );
  }, 30_000);

  it("leaves the PR branch where it was and no checkout when aborted, and a later revision works", async () => {
    const repo = ledgerRepo();
    const model = new SwitchModel(new HangingModel());
    const { workshop, fix, checkouts } = await diagnosed(repo.remote, model, repo.unrelated);
    const hanging = new HangingModel();
    model.current = hanging;
    const controller = new AbortController();
    const stage = incident(revising(fix, "Also log a warning"), repo.unrelated);
    const running = workshop.revise(
      { incident: stage, instruction: "Also log a warning" },
      context(controller.signal).ctx,
    );
    await until(() => hanging.called);
    controller.abort();

    await expect(running).rejects.toThrow("This operation was aborted");
    expect(checkouts()).toEqual([]);
    expect(git(["rev-parse", fix.pullRequest.branch], repo.remote).trim()).toBe(
      fix.pullRequest.headSha,
    );

    model.current = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/first.mjs",
          old: "return items[0]?.price ?? 0;",
          new: "return items.length > 0 ? items[0].price : 0;",
        }),
        call("run_tests"),
        submit(),
      ],
    ]);
    const revised = await workshop.revise(
      { incident: stage, instruction: "Also log a warning" },
      context().ctx,
    );
    expect(parents(repo.remote, revised.pullRequest.headSha)).toEqual([fix.pullRequest.headSha]);
  }, 30_000);
});

describe("ClaudeWorkshop.prepare", () => {
  it("reverts the commit on a branch from main, runs the suite and opens a Draft PR", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const { workshop, opener, checkouts } = setup(remote, new HangingModel());

    const revert = await workshop.prepare(
      { incident: incident(DIAGNOSING, unrelated), proposal: "revert", revertOf: bug },
      context().ctx,
    );

    const short = bug.slice(0, 7);
    const branch = `oncall/revert-${short}-abc123`;
    const head = git(["rev-parse", branch], remote).trim();
    expect(revert).toEqual({
      summary: `Revert ${short} Read the first price direc…`,
      pullRequest: {
        number: 41,
        url: "https://github.com/acme/ledger/pull/41",
        branch,
        status: "DRAFT",
        headSha: head,
        detail: {
          title: 'Revert "Read the first price directly"',
          files: [{ path: "src/first.mjs", additions: 1, deletions: 1 }],
          lines: [
            "src/first.mjs +1 -1",
            "@@ line 1",
            " export function firstPrice(items) {",
            "-  return items[0].price;",
            "+  return items[0]?.price ?? 0;",
            " }",
          ],
          omittedLines: 0,
        },
      },
      tests: { kind: "counted", command: TEST_COMMAND, passed: 1, total: 1 },
      testedOn: unrelated,
    });
    expect(parents(remote, branch)).toEqual([unrelated]);
    expect(opener.opened.map((pr) => [pr.branch, pr.base, pr.title])).toEqual([
      [branch, "main", 'Revert "Read the first price directly"'],
    ]);
    expect(opener.opened[0]?.body).toContain("**Tests:** 1/1 passed");
    expect(checkouts()).toHaveLength(1);
  }, 30_000);

  it("names the merged PR in a rollback's summary", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const { workshop } = setup(remote, new HangingModel());
    const merged = {
      summary: "Some fix",
      pullRequest: {
        number: 37,
        url: "u",
        branch: "b",
        status: "MERGED" as const,
        headSha: bug,
      },
      tests: { kind: "counted" as const, command: TEST_COMMAND, passed: 1, total: 1 },
      testedOn: bug,
    };
    const rollback = await workshop.prepare(
      {
        incident: incident(
          {
            phase: "regressed",
            merged: { kind: "fix", proposal: merged, mergeSha: bug, mergedAt: 0 },
            rollback: { status: "preparing" },
            eventsSinceMerge: 3,
          },
          unrelated,
        ),
        proposal: "rollback",
        revertOf: bug,
      },
      context().ctx,
    );
    expect(rollback.summary).toBe("Revert of PR #37 on main");
    expect(rollback.pullRequest.branch).toBe(`oncall/rollback-${bug.slice(0, 7)}-abc123`);
  }, 30_000);

  it("deletes the pushed branch again when the Draft PR cannot be opened", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const refusing = new FakeOpener();
    refusing.openDraftPullRequest = async () => {
      throw new Error("GitHub refused to open a draft PR from the branch");
    };
    const { workshop, checkouts } = setup(remote, new HangingModel(), refusing);

    await expect(
      workshop.prepare(
        { incident: incident(DIAGNOSING, unrelated), proposal: "revert", revertOf: bug },
        context().ctx,
      ),
    ).rejects.toThrow(new Error("GitHub refused to open a draft PR from the branch"));
    expect(branches(remote)).toEqual(["main"]);
    expect(checkouts()).toEqual([]);
  }, 30_000);

  it("fails with one line and pushes nothing when the revert conflicts with main", async () => {
    const { remote, bug } = ledgerRepo();
    const later = commitTo(remote, {
      files: {
        "src/first.mjs": "export function firstPrice(items) {\n  return items[0].price * 1;\n}\n",
      },
      message: "Multiply by one",
    });
    const { workshop, opener, checkouts } = setup(remote, new HangingModel());

    await expect(
      workshop.prepare(
        { incident: incident(DIAGNOSING, later), proposal: "revert", revertOf: bug },
        context().ctx,
      ),
    ).rejects.toThrow(
      new Error(`Reverting ${bug.slice(0, 7)} conflicts with main in src/first.mjs`),
    );
    expect(branches(remote)).toEqual(["main"]);
    expect(opener.opened).toEqual([]);
    expect(checkouts()).toEqual([]);
  }, 30_000);

  it("fails with the count when the suite does not pass on the revert", async () => {
    const { remote, bug } = ledgerRepo();
    const later = commitTo(remote, {
      files: {
        "test/direct.test.mjs":
          'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { firstPrice } from "../src/first.mjs";\n\ntest("throws on an empty list", () => assert.throws(() => firstPrice([])));\n',
      },
      message: "Pin the direct read",
    });
    const { workshop, checkouts } = setup(remote, new HangingModel());

    await expect(
      workshop.prepare(
        { incident: incident(DIAGNOSING, later), proposal: "revert", revertOf: bug },
        context().ctx,
      ),
    ).rejects.toThrow(new Error("Tests fail with the revert: 1/2 passed"));
    expect(branches(remote)).toEqual(["main"]);
    expect(checkouts()).toEqual([]);
  }, 30_000);

  it("reports an uncounted run when the policy reads only the exit code", async () => {
    const remote = bareRepo(SHELL_REPO);
    const change = commitTo(remote, {
      files: {
        "lib/greet.sh": "greet() {\n  printf 'Hi, %s!\\n' \"$1\"\n}\n",
        "tests/greet_test.sh": '. ./lib/greet.sh\n[ "$(greet Ann)" = "Hi, Ann!" ] || exit 1\n',
      },
      message: "Say hi",
    });
    const { workshop } = setup(remote, new HangingModel());
    const revert = await workshop.prepare(
      { incident: incident(DIAGNOSING), proposal: "revert", revertOf: change },
      context().ctx,
    );
    expect(revert.tests).toEqual({ kind: "uncounted", command: "sh run-tests.sh" });
    expect(revert.testedOn).toBe(change);
  }, 30_000);

  it("refuses a revert that changes a file the policy protects", async () => {
    const remote = bareRepo({
      ...SHELL_REPO,
      ".oncall-hud.json": policyFile({
        test: { command: ["sh", "run-tests.sh"], report: "exit-code" },
        protectedPaths: ["lib"],
      }),
    });
    const change = commitTo(remote, {
      files: { "lib/greet.sh": "greet() {\n  printf 'Hello, %s!\\n' \"$1\"\n}\n# tuned\n" },
      message: "Tune greet",
    });
    const { workshop } = setup(remote, new HangingModel());
    await expect(
      workshop.prepare(
        { incident: incident(DIAGNOSING), proposal: "revert", revertOf: change },
        context().ctx,
      ),
    ).rejects.toThrow(
      new Error("Revert refused: lib/greet.sh may not be changed: .oncall-hud.json protects lib"),
    );
    expect(branches(remote)).toEqual(["main"]);
  }, 30_000);
});

/** A shell project whose suite blocks while `slow` exists and writes `started` when it does. */
function slowRepo() {
  const control = tempDir("oncall-workshop-slow-");
  const slow = join(control, "slow");
  const started = join(control, "started");
  const remote = bareRepo({
    ...SHELL_REPO,
    "run-tests.sh": `if [ -f "${slow}" ]; then touch "${started}"; sleep 30; fi\nset -e\nfor test in tests/*.sh; do sh "$test"; done\n`,
  });
  return {
    remote,
    slow: () => writeFileSync(slow, ""),
    fast: () => rmSync(slow, { force: true }),
    started: () => existsSync(started),
  };
}

describe("ClaudeWorkshop.retest", () => {
  function hostedFix(remote: string, base: string): Proposal {
    const headSha = commitTo(remote, {
      branch: "oncall/fix-7",
      files: {
        "src/first.mjs": "export function firstPrice(items) {\n  return items[0]?.price ?? 0;\n}\n",
      },
      message: "Guard the empty list",
    });
    return {
      summary: "No first item -> price 0",
      pullRequest: { number: 7, url: "u", branch: "oncall/fix-7", status: "DRAFT", headSha },
      tests: { kind: "counted", command: TEST_COMMAND, passed: 1, total: 1 },
      testedOn: base,
    };
  }

  it("merges the new main into a kept checkout of the PR, re-tests it and pushes the merge", async () => {
    const repo = ledgerRepo();
    const model = new ScriptedModel([[...FIX_TURN, submit()]]);
    const { workshop, checkouts } = setup(repo.remote, model);
    const diagnosed = await workshop.diagnose(
      { incident: incident(DIAGNOSING, repo.unrelated), alert: ALERT },
      context().ctx,
    );
    const fix = diagnosed.fix as Proposal;
    const moved = commitTo(repo.remote, {
      files: { "src/other.mjs": "export const other = 3;\n" },
      message: "Bump other again",
    });

    const retested = await workshop.retest(
      { incident: incident(retesting(fix), moved), proposal: fix },
      context().ctx,
    );

    const head = git(["rev-parse", fix.pullRequest.branch], repo.remote).trim();
    expect(parents(repo.remote, head)).toEqual([fix.pullRequest.headSha, moved]);
    expect(retested).toEqual({
      ...fix,
      pullRequest: { ...fix.pullRequest, headSha: head, detail: fix.pullRequest.detail },
      tests: { kind: "counted", command: TEST_COMMAND, passed: 2, total: 2 },
      testedOn: moved,
    });
    expect(checkouts()).toHaveLength(1);
  }, 30_000);

  it("tests on the main the incident knows, not a newer one it has not heard of", async () => {
    const { remote, unrelated } = ledgerRepo();
    const fix = hostedFix(remote, unrelated);
    const known = commitTo(remote, {
      files: { "src/other.mjs": "export const other = 3;\n" },
      message: "Known",
    });
    commitTo(remote, {
      files: { "src/other.mjs": "export const other = 4;\n" },
      message: "Unheard of",
    });
    const { workshop } = setup(remote, new HangingModel());

    const retested = await workshop.retest(
      { incident: incident(retesting(fix), known), proposal: fix },
      context().ctx,
    );
    expect(retested.testedOn).toBe(known);
    expect(parents(remote, retested.pullRequest.headSha)).toEqual([fix.pullRequest.headSha, known]);
  }, 30_000);

  it("fails with the conflicting file and leaves the PR branch alone when main conflicts", async () => {
    const { remote, unrelated } = ledgerRepo();
    const fix = hostedFix(remote, unrelated);
    const moved = commitTo(remote, {
      files: {
        "src/first.mjs": "export function firstPrice(items) {\n  return items[0].price * 1;\n}\n",
      },
      message: "Multiply by one",
    });
    const { workshop, checkouts } = setup(remote, new HangingModel());

    await expect(
      workshop.retest({ incident: incident(retesting(fix), moved), proposal: fix }, context().ctx),
    ).rejects.toThrow(new Error("Main conflicts with PR #7 in src/first.mjs"));
    expect(git(["rev-parse", "oncall/fix-7"], remote).trim()).toBe(fix.pullRequest.headSha);
    expect(checkouts()).toEqual([]);
  }, 30_000);

  it("refuses a branch that moved on GitHub since the server pushed it", async () => {
    const { remote, unrelated } = ledgerRepo();
    const fix = hostedFix(remote, unrelated);
    commitTo(remote, {
      branch: "oncall/fix-7",
      files: { "src/other.mjs": "x\n" },
      message: "Someone else",
    });
    const { workshop } = setup(remote, new HangingModel());
    await expect(
      workshop.retest(
        { incident: incident(retesting(fix), unrelated), proposal: fix },
        context().ctx,
      ),
    ).rejects.toThrow(new Error("PR #7 changed on GitHub since the server pushed it"));
  }, 30_000);
});

describe("aborting mechanical work", () => {
  it("stops a revert during its test run without a branch or checkout, and a later call works", async () => {
    const repo = slowRepo();
    const change = commitTo(repo.remote, {
      files: {
        "lib/greet.sh": "greet() {\n  printf 'Hi, %s!\\n' \"$1\"\n}\n",
        "tests/greet_test.sh": '. ./lib/greet.sh\n[ "$(greet Ann)" = "Hi, Ann!" ] || exit 1\n',
      },
      message: "Say hi",
    });
    const { workshop, checkouts } = setup(repo.remote, new HangingModel());
    repo.slow();
    const controller = new AbortController();
    const input = { incident: incident(DIAGNOSING), proposal: "revert" as const, revertOf: change };
    const running = workshop.prepare(input, context(controller.signal).ctx);
    await until(repo.started);
    const abortedAt = Date.now();
    controller.abort();

    await expect(running).rejects.toThrow("This operation was aborted");
    expect(Date.now() - abortedAt).toBeLessThan(5_000);
    expect(branches(repo.remote)).toEqual(["main"]);
    expect(checkouts()).toEqual([]);

    repo.fast();
    const revert = await workshop.prepare(input, context().ctx);
    expect(branches(repo.remote)).toEqual(["main", revert.pullRequest.branch]);
  }, 30_000);

  it("stops a re-test during its test run with the PR branch unchanged, and a later re-test works", async () => {
    const repo = slowRepo();
    const base = git(["rev-parse", "main"], repo.remote).trim();
    const headSha = commitTo(repo.remote, {
      branch: "oncall/fix-8",
      files: { "lib/greet.sh": `greet() {\n  printf 'Hello, %s!\\n' "\${1:-there}"\n}\n` },
      message: "Default the name",
    });
    const moved = commitTo(repo.remote, {
      files: { README: "greetings\n" },
      message: "Add a readme",
    });
    const fix: Proposal = {
      summary: "Default the name",
      pullRequest: { number: 8, url: "u", branch: "oncall/fix-8", status: "DRAFT", headSha },
      tests: { kind: "uncounted", command: "sh run-tests.sh" },
      testedOn: base,
    };
    const { workshop, checkouts } = setup(repo.remote, new HangingModel());
    repo.slow();
    const controller = new AbortController();
    const input = { incident: incident(retesting(fix), moved), proposal: fix };
    const running = workshop.retest(input, context(controller.signal).ctx);
    await until(repo.started);
    controller.abort();

    await expect(running).rejects.toThrow("This operation was aborted");
    expect(git(["rev-parse", "oncall/fix-8"], repo.remote).trim()).toBe(headSha);
    expect(checkouts()).toEqual([]);

    repo.fast();
    const retested = await workshop.retest(input, context().ctx);
    expect(parents(repo.remote, retested.pullRequest.headSha)).toEqual([headSha, moved]);
    expect(retested.testedOn).toBe(moved);
  }, 30_000);
});

describe("announcing each push before it is made", () => {
  it("names the new branch and its tested commit before a diagnosis or a revert pushes", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const model = new ScriptedModel([[...FIX_TURN, submit()]]);
    const { workshop } = setup(remote, model);
    const diagnosis = context(undefined, remote);
    const diagnosed = await workshop.diagnose(
      { incident: incident(DIAGNOSING, unrelated), alert: ALERT },
      diagnosis.ctx,
    );
    const fixBranch = diagnosed.fix?.pullRequest.branch ?? "";
    expect(diagnosis.pushes).toEqual([
      {
        branch: fixBranch,
        headSha: git(["rev-parse", fixBranch], remote).trim(),
        remoteBefore: undefined,
      },
    ]);

    const preparing = context(undefined, remote);
    const revert = await workshop.prepare(
      { incident: incident(DIAGNOSING, unrelated), proposal: "revert", revertOf: bug },
      preparing.ctx,
    );
    expect(preparing.pushes).toEqual([
      {
        branch: revert.pullRequest.branch,
        headSha: revert.pullRequest.headSha,
        remoteBefore: undefined,
      },
    ]);
  }, 30_000);

  it("names the proposal a revision and a re-test will make, while the PR still holds the old head", async () => {
    const repo = ledgerRepo();
    const model = new SwitchModel(new ScriptedModel([[...FIX_TURN, submit()]]));
    const { workshop } = setup(repo.remote, model);
    const diagnosed = await workshop.diagnose(
      { incident: incident(DIAGNOSING, repo.unrelated), alert: ALERT },
      context().ctx,
    );
    const fix = diagnosed.fix as Proposal;
    model.current = new ScriptedModel([
      [
        call("replace_in_file", {
          path: "src/first.mjs",
          old: "return items[0]?.price ?? 0;",
          new: "return items.length > 0 ? items[0].price : 0;",
        }),
        call("run_tests"),
        submit(),
      ],
    ]);
    const revision = context(undefined, repo.remote);
    const revised = await workshop.revise(
      {
        incident: incident(revising(fix, "Use length"), repo.unrelated),
        instruction: "Use length",
      },
      revision.ctx,
    );
    expect(revision.pushes).toEqual([
      {
        branch: fix.pullRequest.branch,
        headSha: revised.pullRequest.headSha,
        proposal: revised,
        remoteBefore: fix.pullRequest.headSha,
      },
    ]);

    const moved = commitTo(repo.remote, {
      files: { "src/other.mjs": "export const other = 3;\n" },
      message: "Bump other again",
    });
    const retest = context(undefined, repo.remote);
    const retested = await workshop.retest(
      { incident: incident(retesting(revised), moved), proposal: revised },
      retest.ctx,
    );
    expect(retest.pushes).toEqual([
      {
        branch: fix.pullRequest.branch,
        headSha: retested.pullRequest.headSha,
        proposal: retested,
        remoteBefore: revised.pullRequest.headSha,
      },
    ]);
  }, 30_000);

  it("pushes nothing when the server refuses the push", async () => {
    const { remote, bug, unrelated } = ledgerRepo();
    const { workshop, opener, checkouts } = setup(remote, new HangingModel());
    const { ctx } = context();
    ctx.beforePush = () => {
      throw new Error("INC-301 no longer wants this work; nothing was pushed");
    };
    await expect(
      workshop.prepare(
        { incident: incident(DIAGNOSING, unrelated), proposal: "revert", revertOf: bug },
        ctx,
      ),
    ).rejects.toThrow("INC-301 no longer wants this work; nothing was pushed");
    expect(branches(remote)).toEqual(["main"]);
    expect(opener.opened).toEqual([]);
    expect(checkouts()).toEqual([]);
  }, 30_000);
});

describe("createWorkshop", () => {
  it("builds the Claude workshop from the anthropic and github config groups", () => {
    const workshop = createWorkshop(
      {
        anthropic: {
          apiKey: "k",
          model: "claude-opus-5-5",
          effort: "low",
          maxTurns: 4,
          budgetMs: 60_000,
        },
        github: { repo: "acme/ledger", auth: { token: "t" }, acceptMode: "merge" },
      },
      {
        github: {
          gitAuthEnv: async () => ({}),
          openDraftPullRequest: async () => ({ number: 1, url: "u", branch: "b" }),
        },
        log: () => {},
      },
    );
    expect(workshop).toBeInstanceOf(ClaudeWorkshop);
  });
});
