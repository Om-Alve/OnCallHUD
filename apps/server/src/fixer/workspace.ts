import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import {
  type CommandSpec,
  DEFAULT_POLICY,
  POLICY_MAX_BYTES,
  parseRepoPolicy,
  protectingGlob,
  REPO_POLICY_FILE,
  type RepoPolicy,
  RepoPolicyError,
} from "./repo-policy";
import { readTestRun, type TestRun } from "./test-report";

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Runs a command without a shell, kills its whole process group on timeout or abort. */
export function run(command: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    const kill = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    const onAbort = () => kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolvePromise({ code, output, timedOut });
    });
  });
}

/** Only what the toolchains need; no tokens or keys reach code that runs in the workspace. */
export function sandboxEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "SystemRoot"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.CI = "1";
  env.npm_config_update_notifier = "false";
  return env;
}

export class PathRejected extends Error {}

/** Manifests, lockfiles and package-manager config: no dependency or script changes. */
const PROTECTED_FILES = new Set([
  "package.json",
  ".npmrc",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "go.mod",
  "go.sum",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "Pipfile",
  "Pipfile.lock",
  "poetry.lock",
  "uv.lock",
  "Cargo.toml",
  "Cargo.lock",
  "Gemfile",
  "Gemfile.lock",
]);

function isProtectedManifest(name: string): boolean {
  return PROTECTED_FILES.has(name) || /^requirements.*\.txt$/.test(name);
}

export function isTestFile(path: string): boolean {
  return (
    /(^|\/)(test|tests|__tests__|spec)\//.test(path) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /_test\.(go|py)$/.test(path) ||
    /(^|\/)test_[^/]*\.py$/.test(path) ||
    /_spec\.rb$/.test(path)
  );
}

export interface WorkspaceOptions {
  /** Extra git environment, e.g. authentication for the remote; asked for before each command. */
  gitEnv: () => Promise<Record<string, string>>;
  /** Where checkouts are made; the system temp directory by default. */
  parentDir?: string;
}

export class Workspace {
  private constructor(
    readonly root: string,
    private readonly options: WorkspaceOptions,
    /** Read from the base branch on the remote, never from files the agent can edit. */
    readonly policy: RepoPolicy,
    /** The policy file and repository files its commands name, which the agent may not edit. */
    private readonly commandFiles: Set<string>,
  ) {}

  /**
   * Shallow-clones `branch` into a new temp directory, also fetches `base` when it differs,
   * and reads the repository's policy file from `base` as the remote has it.
   */
  static async clone(input: {
    remoteUrl: string;
    branch: string;
    base: string;
    options: WorkspaceOptions;
    signal?: AbortSignal;
  }): Promise<Workspace> {
    const root = await realpath(
      await mkdtemp(join(input.options.parentDir ?? tmpdir(), "oncall-fix-")),
    );
    const git = (args: string[], cwd = root) =>
      runGit(args, { cwd, gitEnv: input.options.gitEnv, signal: input.signal });
    try {
      await git(
        ["clone", "-q", "--depth", "20", "--branch", input.branch, input.remoteUrl, root],
        tmpdir(),
      );
      if (input.branch !== input.base) {
        await git([
          "fetch",
          "-q",
          "--depth",
          "20",
          "origin",
          `${input.base}:refs/remotes/origin/${input.base}`,
        ]);
      }
      const policy = await readPolicy(git, input.base);
      const tracked = new Set((await git(["ls-files"])).split("\n"));
      const commandFiles = new Set([REPO_POLICY_FILE]);
      for (const arg of [...(policy.install?.command ?? []), ...policy.test.command]) {
        const path = posix.normalize(arg);
        if (tracked.has(path)) commandFiles.add(path);
      }
      return new Workspace(root, input.options, policy, commandFiles);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }

  async install(signal?: AbortSignal): Promise<void> {
    const install = this.policy.install;
    if (!install) return;
    const label = install.command.slice(0, 2).join(" ");
    const result = await this.runCommand(install, signal).catch((error: unknown) => {
      throw new Error(`${label} could not start: ${errorText(error)}`);
    });
    if (result.timedOut) {
      throw new Error(`${label} timed out after ${install.timeoutMs / 1000}s`);
    }
    if (result.code !== 0) {
      const npmError = result.output.split("\n").find((line) => /^npm (ERR!|error) /.test(line));
      throw new Error(`${label} failed: ${npmError?.trim() ?? lastLine(result.output)}`);
    }
  }

  async runTests(signal?: AbortSignal): Promise<TestRun> {
    const { report } = this.policy.test;
    try {
      return readTestRun(report, await this.runCommand(this.policy.test, signal));
    } catch (error) {
      return {
        passed: 0,
        failed: 0,
        total: 0,
        ok: false,
        counted: report !== "exit-code",
        failures: `${this.policy.test.command[0]} could not start: ${errorText(error)}`,
        timedOut: false,
      };
    }
  }

  private runCommand(spec: CommandSpec, signal: AbortSignal | undefined): Promise<RunResult> {
    const [program, ...args] = spec.command as [string, ...string[]];
    return run(program, args, {
      cwd: this.root,
      env: sandboxEnv(),
      timeoutMs: spec.timeoutMs,
      ...(signal ? { signal } : {}),
    });
  }

  /** Resolves a model-supplied path; throws PathRejected when it leaves the workspace. */
  async resolve(
    path: string,
    intent: "read" | "write",
  ): Promise<{ absolute: string; relativePath: string }> {
    if (path.includes("\0")) throw new PathRejected("path contains a NUL byte");
    const absolute = resolve(this.root, path);
    const relativePath = relative(this.root, absolute);
    if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
      throw new PathRejected(`${path} is outside the workspace`);
    }
    // A symlink inside the repo could still point outside it, so check the real location too.
    const real = await realpathOfExistingAncestor(absolute);
    if (real !== this.root && !real.startsWith(this.root + sep)) {
      throw new PathRejected(`${path} resolves outside the workspace`);
    }
    const parts = relativePath.split(sep);
    if (parts[0] === ".git") throw new PathRejected(`${path} is inside .git`);
    if (intent === "write") {
      // Through a symlink the real file may be a protected one under another name.
      for (const target of new Set([
        parts.join("/"),
        relative(this.root, real).split(sep).join("/"),
      ])) {
        this.refuseProtected(target);
      }
    }
    return { absolute, relativePath: parts.join("/") };
  }

  private refuseProtected(path: string): void {
    const parts = path.split("/");
    if (parts.includes("node_modules")) throw new PathRejected(`${path} is inside node_modules`);
    const name = basename(path);
    if (isProtectedManifest(name)) {
      throw new PathRejected(`${name} may not be changed: no dependency or script changes`);
    }
    if (this.commandFiles.has(path)) {
      throw new PathRejected(
        `${path} may not be changed: it holds the rules or commands the tests run with`,
      );
    }
    const glob = protectingGlob(this.policy, path);
    if (glob !== undefined) {
      throw new PathRejected(`${path} may not be changed: ${REPO_POLICY_FILE} protects ${glob}`);
    }
  }

  async readFile(path: string): Promise<string> {
    const { absolute } = await this.resolve(path, "read");
    return readFile(absolute, "utf8");
  }

  async writeFile(path: string, content: string): Promise<string> {
    const { absolute, relativePath } = await this.resolve(path, "write");
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
    return relativePath;
  }

  async listFiles(): Promise<string[]> {
    const output = await this.git(["ls-files"]);
    return output.split("\n").filter((line) => line.length > 0);
  }

  /** Paths that differ from `ref`, including new untracked files. */
  async changedFiles(ref: string): Promise<string[]> {
    const tracked = await this.git(["diff", "--name-only", ref]);
    const untracked = await this.git(["ls-files", "--others", "--exclude-standard"]);
    return [...new Set([...tracked.split("\n"), ...untracked.split("\n")])].filter(
      (line) => line.length > 0,
    );
  }

  /** Files and added plus removed lines that differ from `ref`, new untracked files included. */
  async diffStat(ref: string): Promise<{ files: number; lines: number }> {
    await this.git(["add", "-A", "--intent-to-add"]);
    const rows = (await this.git(["diff", "--numstat", ref]))
      .split("\n")
      .filter((line) => line.length > 0);
    let lines = 0;
    for (const row of rows) {
      const [added, removed] = row.split("\t");
      // Binary files show "-" for both counts.
      lines += (Number(added) || 0) + (Number(removed) || 0);
    }
    return { files: rows.length, lines };
  }

  async diff(ref: string): Promise<string> {
    await this.git(["add", "-A", "--intent-to-add"]);
    return this.git(["diff", ref]);
  }

  async commitAndPush(input: {
    branch: string;
    message: string;
    author: { name: string; email: string };
    signal?: AbortSignal;
  }): Promise<string> {
    await this.git(["add", "-A"]);
    await this.git(
      [
        "-c",
        `user.name=${input.author.name}`,
        "-c",
        `user.email=${input.author.email}`,
        "commit",
        "-q",
        "--no-verify",
        "-m",
        input.message,
      ],
      { signal: input.signal },
    );
    await this.git(["push", "-q", "origin", `HEAD:refs/heads/${input.branch}`], {
      signal: input.signal,
    });
    return (await this.git(["rev-parse", "HEAD"])).trim();
  }

  git(args: string[], options: { signal?: AbortSignal } = {}): Promise<string> {
    return runGit(args, { cwd: this.root, gitEnv: this.options.gitEnv, signal: options.signal });
  }

  async remove(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
}

async function runGit(
  args: string[],
  options: {
    cwd: string;
    gitEnv: () => Promise<Record<string, string>>;
    signal: AbortSignal | undefined;
  },
): Promise<string> {
  const result = await run("git", args, {
    cwd: options.cwd,
    env: {
      ...sandboxEnv(),
      // Isolated from user config so hooks, signing and templates cannot interfere.
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...(await options.gitEnv()),
    },
    timeoutMs: 60_000,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (result.code !== 0) {
    throw new Error(`git ${args[0]} failed: ${lastLine(result.output)}`);
  }
  return result.output;
}

/** The policy as the remote's `base` holds it: the default when absent, an error when malformed. */
async function readPolicy(
  git: (args: string[]) => Promise<string>,
  base: string,
): Promise<RepoPolicy> {
  const entry = (
    await git(["ls-tree", "-l", `refs/remotes/origin/${base}`, "--", REPO_POLICY_FILE])
  )
    .trim()
    .split(/\s+/);
  if (entry.length < 4) return DEFAULT_POLICY;
  const [mode, type, sha, size] = entry as [string, string, string, string];
  if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
    throw new RepoPolicyError(`${REPO_POLICY_FILE} on ${base} is not a regular file`);
  }
  if (Number(size) > POLICY_MAX_BYTES) {
    throw new RepoPolicyError(
      `${REPO_POLICY_FILE} on ${base} is larger than ${POLICY_MAX_BYTES / 1024} KiB`,
    );
  }
  return parseRepoPolicy(await git(["cat-file", "blob", sha]), base);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function realpathOfExistingAncestor(path: string): Promise<string> {
  let current = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(current), ...rest.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.push(basename(current));
      current = parent;
    }
  }
}

function lastLine(output: string): string {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "no output";
}
