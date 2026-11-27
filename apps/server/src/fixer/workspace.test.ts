import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "./repo-policy";
import {
  bareRepo,
  commitTo,
  PYTHON_REPO,
  policyFile,
  removeTestRepos,
  SHELL_REPO,
  TINY_REPO,
} from "./testing";
import { Workspace } from "./workspace";

const workspaces: Workspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((ws) => ws.remove()));
  removeTestRepos();
});

async function clone(remoteUrl: string, branch = "main", parentDir?: string): Promise<Workspace> {
  const ws = await Workspace.clone({
    remoteUrl,
    branch,
    base: "main",
    options: { gitEnv: async () => ({}), ...(parentDir ? { parentDir } : {}) },
  });
  workspaces.push(ws);
  return ws;
}

const hasGo = spawnSync("go", ["version"]).status === 0;

describe("the repository policy file", () => {
  it("falls back to today's npm rules when main has no policy file", async () => {
    const ws = await clone(bareRepo(TINY_REPO));
    expect(ws.policy).toEqual(DEFAULT_POLICY);
  });

  it("is read from main as the remote has it, not from the branch the agent works on", async () => {
    const remote = bareRepo(PYTHON_REPO);
    const weakened = policyFile({ test: { command: ["true"], report: "exit-code" } });
    commitTo(remote, {
      branch: "oncall/fix-1",
      files: { ".oncall-hud.json": weakened },
      message: "edit",
    });
    const ws = await clone(remote, "oncall/fix-1");
    expect(readFileSync(join(ws.root, ".oncall-hud.json"), "utf8")).toBe(weakened);
    expect(ws.policy.source).toBe(".oncall-hud.json on main");
    expect(ws.policy.test).toEqual({
      command: ["python3", "-m", "unittest", "discover", "-s", "tests", "-t", "."],
      report: "unittest",
      timeoutMs: 30_000,
    });
  });

  it("fails the clone with a one-line reason and leaves no checkout when the file is malformed", async () => {
    const parentDir = mkdtempSync(join(tmpdir(), "oncall-policy-test-"));
    const remote = bareRepo({
      ...TINY_REPO,
      ".oncall-hud.json": policyFile({ test: { command: "npm test", report: "tap" } }),
    });
    await expect(clone(remote, "main", parentDir)).rejects.toThrow(
      new Error(
        ".oncall-hud.json on main is invalid: test.command: Invalid input: expected array, received string",
      ),
    );
    expect(readdirSync(parentDir)).toEqual([]);
    rmSync(parentDir, { recursive: true, force: true });
  });
});

describe("Workspace write protection", () => {
  it.each([
    [".oncall-hud.json", "it holds the rules or commands the tests run with"],
    ["tests/__init__.py", ".oncall-hud.json protects tests/__init__.py"],
    ["pyproject.toml", "no dependency or script changes"],
    ["requirements-dev.txt", "no dependency or script changes"],
  ])("refuses to write %s in the Python repo", async (path, reason) => {
    const ws = await clone(bareRepo(PYTHON_REPO));
    await expect(ws.writeFile(path, "x")).rejects.toThrow(reason);
  });

  it("refuses the script the test command names", async () => {
    const ws = await clone(bareRepo(SHELL_REPO));
    await expect(ws.writeFile("./run-tests.sh", "exit 0\n")).rejects.toThrow(
      "run-tests.sh may not be changed: it holds the rules or commands the tests run with",
    );
    await expect(ws.writeFile("tests/greet_test.sh", "exit 0\n")).resolves.toBe(
      "tests/greet_test.sh",
    );
  });

  it("refuses a write through a symlink whose target is protected", async () => {
    const ws = await clone(bareRepo(PYTHON_REPO));
    symlinkSync(".oncall-hud.json", join(ws.root, "notes.json"));
    await expect(ws.writeFile("notes.json", "{}")).rejects.toThrow(
      ".oncall-hud.json may not be changed",
    );
  });
});

describe("Workspace commands from the policy", () => {
  it("runs the test command without the server's environment", async () => {
    const remote = bareRepo({
      ".oncall-hud.json": policyFile({
        test: { command: ["sh", "check-env.sh"], report: "exit-code" },
      }),
      "check-env.sh": '[ -z "$ONCALL_POLICY_TEST_SECRET" ] || { echo "secret leaked"; exit 1; }\n',
    });
    const ws = await clone(remote);
    process.env.ONCALL_POLICY_TEST_SECRET = "s3cret";
    try {
      expect(await ws.runTests()).toMatchObject({ ok: true, counted: false });
    } finally {
      delete process.env.ONCALL_POLICY_TEST_SECRET;
    }
  });

  it("kills a test run at the policy's time limit", async () => {
    const remote = bareRepo({
      ".oncall-hud.json": policyFile({
        test: { command: ["sleep", "5"], report: "exit-code", timeoutSeconds: 1 },
      }),
    });
    const ws = await clone(remote);
    const started = Date.now();
    expect(await ws.runTests()).toMatchObject({
      ok: false,
      timedOut: true,
      failures: "the test run timed out",
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("fails the install with the command's name and last line", async () => {
    const remote = bareRepo({
      ".oncall-hud.json": policyFile({
        install: { command: ["sh", "-c", "echo 'no such index'; exit 3"] },
        test: { command: ["true"], report: "exit-code" },
      }),
    });
    const ws = await clone(remote);
    await expect(ws.install()).rejects.toThrow(new Error("sh -c failed: no such index"));
  });

  it("reports a test command that cannot start as a failed run", async () => {
    const remote = bareRepo({
      ".oncall-hud.json": policyFile({
        test: { command: ["oncall-no-such-runner"], report: "tap" },
      }),
    });
    const ws = await clone(remote);
    expect(await ws.runTests()).toMatchObject({
      ok: false,
      total: 0,
      failures: "oncall-no-such-runner could not start: spawn oncall-no-such-runner ENOENT",
    });
  });

  it.skipIf(!hasGo)("counts a real go test -v run", async () => {
    const remote = bareRepo({
      ".oncall-hud.json": policyFile({
        test: { command: ["go", "test", "-count=1", "-v", "./..."], report: "go-test" },
      }),
      "go.mod": "module example.com/prices\n\ngo 1.22\n",
      "prices.go": "package prices\n\nfunc First(p []int) int { return p[0] }\n",
      "prices_test.go":
        'package prices\n\nimport "testing"\n\nfunc TestFirst(t *testing.T) {\n\tif First([]int{5}) != 5 {\n\t\tt.Fatal("want 5")\n\t}\n}\n',
    });
    const ws = await clone(remote);
    expect(await ws.runTests()).toEqual({
      passed: 1,
      failed: 0,
      total: 1,
      ok: true,
      counted: true,
      failures: "",
      timedOut: false,
    });
    await expect(ws.writeFile("go.mod", "module x\n")).rejects.toThrow("go.mod may not be changed");
  });
});
