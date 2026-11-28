import { afterEach, describe, expect, it } from "vitest";
import { type RunAgentInput, runAgent } from "./agent";
import {
  bareRepo,
  call,
  policyFile,
  removeTestModels,
  removeTestRepos,
  ScriptedModel,
  TINY_REPO,
} from "./testing";
import { Workspace } from "./workspace";

const FIX = call("replace_in_file", {
  path: "src/first.mjs",
  old: "return items[0].price;",
  new: "return items[0]?.price ?? 0;",
});
const ADD_TEST = call("replace_in_file", {
  path: "test/first.test.mjs",
  old: "assert.equal(firstPrice([{ price: 5 }]), 5);\n});\n",
  new: 'assert.equal(firstPrice([{ price: 5 }]), 5);\n});\n\ntest("is 0 for no items", () => {\n  assert.equal(firstPrice([]), 0);\n});\n',
});
const RUN = call("run_tests");
const SUBMIT = call("submit", {
  rootCauseOneLiner: "Empty items read in first.mjs:2",
  proposedFixOneLiner: "Default missing first price to 0",
  prTitle: "Default the first price of an empty list to 0",
  prSummary: "- guard",
});

const workspaces: Workspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((ws) => ws.remove()));
  removeTestRepos();
  removeTestModels();
});

async function tinyWorkspace(files = TINY_REPO): Promise<Workspace> {
  const ws = await Workspace.clone({
    remoteUrl: bareRepo(files),
    branch: "main",
    base: "main",
    options: { gitEnv: async () => ({}) },
  });
  workspaces.push(ws);
  return ws;
}

async function agent(model: ScriptedModel, overrides: Partial<RunAgentInput> = {}) {
  return runAgent({
    model,
    workspace: await tinyWorkspace(),
    system: "s",
    firstMessage: "m",
    rules: { baseRef: "HEAD", testsBefore: 1, requireAddedTest: true },
    maxTurns: 4,
    signal: new AbortController().signal,
    ...overrides,
  });
}

describe("runAgent submit rules", () => {
  it("rejects a submit that comes after an edit but before a test run, then accepts it", async () => {
    const model = new ScriptedModel([
      [FIX, ADD_TEST, SUBMIT],
      [RUN, SUBMIT],
    ]);
    const result = await agent(model);
    expect(model.resultsAfter(0)).toEqual([
      { content: "replaced 1 occurrence in src/first.mjs", isError: false },
      { content: "replaced 1 occurrence in test/first.test.mjs", isError: false },
      {
        content: "submit rejected: run_tests after your last edit before submitting",
        isError: true,
      },
    ]);
    expect(result).toMatchObject({
      turns: 2,
      tests: { passed: 2, failed: 0, total: 2, ok: true },
      submission: { rootCauseOneLiner: "Empty items read in first.mjs:2" },
    });
  });

  it("rejects a 39-character cause line, naming the limit", async () => {
    const long = call("submit", {
      ...SUBMIT.input,
      rootCauseOneLiner: "x".repeat(39),
    });
    const model = new ScriptedModel([[FIX, ADD_TEST, RUN, long], [SUBMIT]]);
    const result = await agent(model);
    expect(model.resultsAfter(0).at(-1)).toEqual({
      content: "submit rejected: rootCauseOneLiner is 39 characters; the limit is 38",
      isError: true,
    });
    expect(result.turns).toBe(2);
  });

  it("rejects a submit that adds no test", async () => {
    const model = new ScriptedModel([
      [FIX, RUN, SUBMIT],
      [ADD_TEST, RUN, SUBMIT],
    ]);
    const result = await agent(model);
    expect(model.resultsAfter(0).at(-1)).toEqual({
      content:
        "submit rejected: the suite has 1 tests, as many as before your edits (1); add a test that fails without the fix",
      isError: true,
    });
    expect(result.tests.total).toBe(2);
  });

  it("rejects a submit that changes only tests", async () => {
    const model = new ScriptedModel([[ADD_TEST, RUN, SUBMIT]]);
    await expect(agent(model, { maxTurns: 1 })).rejects.toThrow(
      "Agent gave up: no accepted fix after 1 model turns",
    );
    expect(model.requests).toHaveLength(1);
  });

  it("rejects paths outside the workspace and protected files", async () => {
    const model = new ScriptedModel([
      [call("read_file", { path: "../../etc/passwd" })],
      [call("write_file", { path: "/tmp/oncall-escape.txt", content: "x" })],
      [call("replace_in_file", { path: "package.json", old: '"test"', new: '"x"' })],
      [call("read_file", { path: ".git/config" })],
      [FIX, ADD_TEST, RUN, SUBMIT],
    ]);
    await agent(model, { maxTurns: 5 });
    expect([0, 1, 2, 3].map((turn) => model.resultsAfter(turn))).toEqual([
      [{ content: "rejected: ../../etc/passwd is outside the workspace", isError: true }],
      [{ content: "rejected: /tmp/oncall-escape.txt is outside the workspace", isError: true }],
      [
        {
          content: "rejected: package.json may not be changed: no dependency or script changes",
          isError: true,
        },
      ],
      [{ content: "rejected: .git/config is inside .git", isError: true }],
    ]);
  });

  it("returns failing test output to the model and refuses the submit", async () => {
    const breakIt = call("replace_in_file", {
      path: "src/first.mjs",
      old: "return items[0].price;",
      new: "return 1;",
    });
    const turnTwo = new ScriptedModel([[breakIt, RUN, SUBMIT], []]);
    await expect(agent(turnTwo, { maxTurns: 2 })).rejects.toThrow("Agent gave up");
    const results = turnTwo.resultsAfter(0);
    expect(results[1]?.content).toContain("passed 0/1, failed 1");
    expect(results[1]?.content).toContain("not ok 1 - reads the first price");
    expect(results[2]).toEqual({
      content: "submit rejected: the last test run did not pass completely (passed 0/1, failed 1)",
      isError: true,
    });
  });

  it("refuses a submit larger than the repository's file and line limits", async () => {
    const workspace = await tinyWorkspace({
      ...TINY_REPO,
      ".oncall-hud.json": policyFile({
        test: { command: ["npm", "test"], report: "tap" },
        limits: { maxFiles: 2, maxLines: 5 },
      }),
    });
    const extra = call("write_file", { path: "src/extra.mjs", content: "export const x = 1;\n" });
    const model = new ScriptedModel([[FIX, ADD_TEST, extra, RUN, SUBMIT], []]);
    await expect(agent(model, { workspace, maxTurns: 2 })).rejects.toThrow("Agent gave up");
    expect(model.resultsAfter(0).at(-1)).toEqual({
      content:
        "submit rejected: the change touches 3 files; this repository allows at most 2; the change adds and removes 7 lines; this repository allows at most 5",
      isError: true,
    });
  });
});

describe("runAgent search tools", () => {
  it("greps and lists the checkout, with the files the agent has written", async () => {
    const model = new ScriptedModel([
      [
        call("write_file", { path: "src/extra.mjs", content: "export const firstPrice = 1;\n" }),
        call("grep", { pattern: "export .*firstPrice" }),
        call("grep", { pattern: "FIRSTPRICE(", literal: true, ignoreCase: true, path: "test" }),
        call("grep", { pattern: "price", glob: "*.test.mjs" }),
        call("grep", { pattern: "nowhere in the repository" }),
        call("list_files"),
        call("list_files", { path: "src", glob: "*.mjs" }),
        call("list_files", { glob: "*.py" }),
      ],
      [FIX, ADD_TEST, RUN, SUBMIT],
    ]);
    await agent(model);
    expect(model.resultsAfter(0).slice(1)).toEqual([
      {
        content:
          "src/extra.mjs:1:export const firstPrice = 1;\nsrc/first.mjs:1:export function firstPrice(items) {",
        isError: false,
      },
      {
        content: "test/first.test.mjs:6:  assert.equal(firstPrice([{ price: 5 }]), 5);",
        isError: false,
      },
      {
        content:
          'test/first.test.mjs:5:test("reads the first price", () => {\ntest/first.test.mjs:6:  assert.equal(firstPrice([{ price: 5 }]), 5);',
        isError: false,
      },
      { content: "no matches", isError: false },
      {
        content:
          "package-lock.json\npackage.json\nsrc/extra.mjs\nsrc/first.mjs\ntest/first.test.mjs",
        isError: false,
      },
      { content: "src/extra.mjs\nsrc/first.mjs", isError: false },
      { content: "no files match", isError: false },
    ]);
  });

  it("refuses a search outside the checkout and reports a malformed pattern", async () => {
    const model = new ScriptedModel([
      [call("grep", { pattern: "root", path: "../.." })],
      [call("list_files", { glob: "../../**" })],
      [call("grep", { pattern: "firstPrice(" })],
      [FIX, ADD_TEST, RUN, SUBMIT],
    ]);
    await agent(model);
    expect(model.resultsAfter(0)).toEqual([
      { content: "rejected: ../.. is outside the workspace", isError: true },
    ]);
    expect(model.resultsAfter(1)[0]).toMatchObject({ isError: true });
    expect(model.resultsAfter(1)[0]?.content).toContain("outside repository");
    expect(model.resultsAfter(2)[0]).toMatchObject({ isError: true });
    expect(model.resultsAfter(2)[0]?.content).toMatch(/^search failed: /);
  });

  it("reads a part of a file by line and says where to read on", async () => {
    const model = new ScriptedModel([
      [
        call("read_file", { path: "test/first.test.mjs", offset: 5, limit: 2 }),
        call("read_file", { path: "src/first.mjs", offset: 3 }),
        call("read_file", { path: "src/first.mjs", offset: 9 }),
      ],
      [FIX, ADD_TEST, RUN, SUBMIT],
    ]);
    await agent(model);
    expect(model.resultsAfter(0)).toEqual([
      {
        content:
          'test("reads the first price", () => {\n  assert.equal(firstPrice([{ price: 5 }]), 5);\n…(lines 5-6 of 7; read on with offset 7)',
        isError: false,
      },
      { content: "}\n…(lines 3-3 of 3)", isError: false },
      {
        content: "offset 9 is past the end of the file, which has 3 lines",
        isError: true,
      },
    ]);
  });
});

describe("runAgent loop rules", () => {
  it("runs nothing after an accepted submit and asks the model nothing more", async () => {
    const model = new ScriptedModel([
      [FIX, ADD_TEST, RUN, SUBMIT, call("write_file", { path: "src/after.mjs", content: "late" })],
    ]);
    const workspace = await tinyWorkspace();
    const result = await agent(model, { workspace });
    expect(result.tests).toMatchObject({ ok: true, passed: 2, total: 2 });
    expect(result.turns).toBe(1);
    expect(model.requests).toHaveLength(1);
    expect((await workspace.changedFiles("HEAD")).sort()).toEqual([
      "src/first.mjs",
      "test/first.test.mjs",
    ]);
  });

  it("does not run the calls that follow a failed one in the same reply", async () => {
    const model = new ScriptedModel([
      [
        call("replace_in_file", { path: "src/first.mjs", old: "not in the file", new: "x" }),
        call("write_file", { path: "src/after.mjs", content: "late" }),
      ],
      [FIX, ADD_TEST, RUN, SUBMIT],
    ]);
    const workspace = await tinyWorkspace();
    await agent(model, { workspace });
    expect(model.resultsAfter(0)).toEqual([
      {
        content:
          "`old` occurs 0 times in src/first.mjs; it must occur exactly once. Copy it exactly from the file, without line-number prefixes.",
        isError: true,
      },
      { content: "not run: an earlier call in this turn failed", isError: true },
    ]);
    expect((await workspace.changedFiles("HEAD")).sort()).toEqual([
      "src/first.mjs",
      "test/first.test.mjs",
    ]);
  });

  it("counts replies without a tool call against the turn limit, each answered with the nudge", async () => {
    const model = new ScriptedModel([[]]);
    await expect(agent(model, { maxTurns: 3 })).rejects.toThrow(
      new Error("Agent gave up: no accepted fix after 3 model turns"),
    );
    expect(model.requests).toHaveLength(3);
    expect(model.requests[2]?.at(-1)).toMatchObject({
      role: "user",
      content:
        "No one will reply to text. Act now with the tools: make the edits, run_tests and submit in one turn.",
    });
  });
});
