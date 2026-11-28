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

interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Kills the command once it has printed more than this, and returns what it printed so far. */
  maxOutputChars?: number;
}

/** Runs a command without a shell, kills its whole process group on timeout or abort. */
function run(command: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const kill = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    };
    const collect = (chunk: string) => {
      output += chunk;
      if (options.maxOutputChars !== undefined && output.length > options.maxOutputChars) kill();
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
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
function sandboxEnv(): Record<string, string> {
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

/** A search git refused or could not finish, such as one with a malformed pattern. */
export class SearchRejected extends Error {}

/** Where a model-supplied search looks: a file or directory, and a glob its paths must match. */
export interface SearchScope {
  path?: string | undefined;
  glob?: string | undefined;
}

const SEARCH_TIMEOUT_MS = 15_000;
const SEARCH_MAX_CHARS = 200_000;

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

type Author = { name: string; email: string };

type Rules = { policy: RepoPolicy; commandFiles: Set<string> };

export class Workspace {
  private constructor(
    readonly root: string,
    private readonly options: WorkspaceOptions,
    private readonly base: string,
    private readonly depth: number,
    private rules: Rules,
  ) {}

  /** Read from the base branch on the remote, never from files the agent can edit. */
  get policy(): RepoPolicy {
    return this.rules.policy;
  }

  /**
   * Shallow-clones `branch` into a new temp directory, also fetches `base` when it differs,
   * and reads the repository's policy file from `base` as the remote has it.
   */
  static async clone(input: {
    remoteUrl: string;
    branch: string;
    base: string;
    options: WorkspaceOptions;
    /** Commits of history to fetch per branch; 20 by default. */
    depth?: number;
    signal?: AbortSignal;
  }): Promise<Workspace> {
    const depth = input.depth ?? 20;
    const root = await realpath(
      await mkdtemp(join(input.options.parentDir ?? tmpdir(), "oncall-fix-")),
    );
    const git = (args: string[], cwd = root) =>
      runGit(args, { cwd, gitEnv: input.options.gitEnv, signal: input.signal });
    try {
      await git(
        ["clone", "-q", "--depth", String(depth), "--branch", input.branch, input.remoteUrl, root],
        tmpdir(),
      );
      if (input.branch !== input.base) await git(fetchBaseArgs(input.base, depth));
      const rules = await readRules(git, input.base);
      return new Workspace(root, input.options, input.base, depth, rules);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }

  /** Fetches the base branch again and reads its policy file anew, for a checkout kept a while. */
  async refreshBase(signal?: AbortSignal): Promise<void> {
    const git = (args: string[]) => this.git(args, { signal });
    await git(fetchBaseArgs(this.base, this.depth));
    this.rules = await readRules(git, this.base);
  }

  /** The commit the remote's base branch pointed at when it was last fetched. */
  baseTip(): Promise<string> {
    return this.revParse(`refs/remotes/origin/${this.base}`);
  }

  async revParse(ref: string): Promise<string> {
    return (await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
  }

  /** Whether `commit` is `of` or one of its ancestors in the fetched history. */
  async isAncestor(commit: string, of: string): Promise<boolean> {
    return (await this.tryGit(["merge-base", "--is-ancestor", commit, of])).code === 0;
  }

  /** Reverts `commit` with one new commit; a conflict or an empty result throws one line. */
  async revert(commit: string, author: Author, signal?: AbortSignal): Promise<void> {
    const short = commit.slice(0, 7);
    const parents = (await this.git(["rev-list", "--parents", "-n", "1", commit]))
      .trim()
      .split(" ");
    // A merge commit is reverted against its first parent, the branch it was merged into.
    const mainline = parents.length > 2 ? ["-m", "1"] : [];
    const result = await this.tryGit(
      [...identity(author), "revert", "--no-edit", ...mainline, commit],
      { signal },
    );
    if (signal?.aborted) throw signal.reason;
    if (result.code === 0) return;
    const conflicts = await this.conflictedFiles();
    if (conflicts.length > 0) {
      throw new Error(`Reverting ${short} conflicts with main in ${listPaths(conflicts)}`);
    }
    if ((await this.git(["status", "--porcelain"])).trim() === "") {
      throw new Error(`Reverting ${short} changes nothing on main`);
    }
    throw new Error(`git revert failed: ${lastLine(result.output)}`);
  }

  /**
   * Merges `commit` into the checked-out branch with a merge commit. A conflicted merge is left
   * in progress and its files are returned.
   */
  async merge(
    commit: string,
    author: Author,
    signal?: AbortSignal,
  ): Promise<{ conflicts: string[] }> {
    const result = await this.tryGit(
      [...identity(author), "merge", "--no-edit", "--no-ff", commit],
      { signal },
    );
    if (signal?.aborted) throw signal.reason;
    if (result.code === 0) return { conflicts: [] };
    const conflicts = await this.conflictedFiles();
    if (conflicts.length === 0) throw new Error(`git merge failed: ${lastLine(result.output)}`);
    return { conflicts };
  }

  /**
   * Drops uncommitted changes and files git neither tracks nor ignores, such as test output.
   * Returns whether it removed any file, which may have been installed dependencies.
   */
  async clean(): Promise<boolean> {
    await this.git(["reset", "-q", "--hard", "HEAD"]);
    return (await this.git(["clean", "-fd"])).trim() !== "";
  }

  private async conflictedFiles(): Promise<string[]> {
    const output = await this.git(["diff", "--name-only", "--diff-filter=U"]);
    return output.split("\n").filter((line) => line.length > 0);
  }

  /**
   * Pushes HEAD to `branch`. `replacing` is the commit the branch must still be at, so a push
   * never overwrites someone else's; without it the branch must be new. An aborted push puts
   * the branch back where it was, so a later call finds it as it left it.
   */
  async push(branch: string, options: { replacing?: string; signal?: AbortSignal }): Promise<void> {
    const ref = `refs/heads/${branch}`;
    const head = await this.revParse("HEAD");
    try {
      await this.git(
        [
          "push",
          "-q",
          `--force-with-lease=${ref}:${options.replacing ?? ""}`,
          "origin",
          `HEAD:${ref}`,
        ],
        { signal: options.signal },
      );
      if (options.signal?.aborted) throw options.signal.reason;
    } catch (error) {
      if (options.signal?.aborted) await this.undoPush(branch, head, options.replacing);
      throw error;
    }
  }

  /** Puts `branch` back to `previous` (or deletes it) if it is still at `pushed`; best effort. */
  async undoPush(branch: string, pushed: string, previous: string | undefined): Promise<void> {
    const ref = `refs/heads/${branch}`;
    await this.tryGit([
      "push",
      "-q",
      `--force-with-lease=${ref}:${pushed}`,
      "origin",
      previous ? `${previous}:${ref}` : `:${ref}`,
    ]);
  }

  /** The commit that last changed each line of `path` at `ref`, by line number from 1. */
  async blame(ref: string, path: string): Promise<BlamedLine[]> {
    const output = await this.git(["blame", "--line-porcelain", ref, "--", path]);
    const lines: BlamedLine[] = [];
    let current: Partial<BlamedLine> = {};
    for (const row of output.split("\n")) {
      const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(row);
      if (header) {
        current = { sha: header[1] ?? "", line: Number(header[2]), boundary: false, summary: "" };
      } else if (row.startsWith("summary ")) {
        current.summary = row.slice("summary ".length);
      } else if (row === "boundary") {
        current.boundary = true;
      } else if (row.startsWith("\t")) {
        lines.push({ ...(current as BlamedLine), content: row.slice(1) });
      }
    }
    return lines;
  }

  /**
   * What the repository's rules refuse in the change from `ref`: protected paths, and the
   * policy file's file and line limits. Empty when the change may go ahead.
   */
  async changeProblems(ref: string): Promise<string[]> {
    const problems: string[] = [];
    for (const path of await this.changedFiles(ref)) {
      try {
        this.refuseProtected(path);
      } catch (error) {
        if (!(error instanceof PathRejected)) throw error;
        problems.push(error.message);
      }
    }
    return [...problems, ...(await this.limitProblems(ref))];
  }

  /** The policy file's file and line limits that the change from `ref` exceeds. */
  async limitProblems(ref: string): Promise<string[]> {
    const { maxFiles, maxLines } = this.policy.limits;
    if (maxFiles === undefined && maxLines === undefined) return [];
    const stat = await this.diffStat(ref);
    const problems: string[] = [];
    if (maxFiles !== undefined && stat.files > maxFiles) {
      problems.push(
        `the change touches ${stat.files} files; this repository allows at most ${maxFiles}`,
      );
    }
    if (maxLines !== undefined && stat.lines > maxLines) {
      problems.push(
        `the change adds and removes ${stat.lines} lines; this repository allows at most ${maxLines}`,
      );
    }
    return problems;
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
      signal,
    });
  }

  /** Resolves a model-supplied path; throws PathRejected when it leaves the workspace. */
  private async resolve(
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

  /** Throws PathRejected when the rules forbid changing `path`. */
  refuseProtected(path: string): void {
    const parts = path.split("/");
    if (parts.includes("node_modules")) throw new PathRejected(`${path} is inside node_modules`);
    const name = basename(path);
    if (isProtectedManifest(name)) {
      throw new PathRejected(`${name} may not be changed: no dependency or script changes`);
    }
    if (this.rules.commandFiles.has(path)) {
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

  /** The files in `scope`: tracked ones, and untracked ones git does not ignore. */
  async findFiles(scope: SearchScope): Promise<string[]> {
    const result = await this.tryGit([
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...(await this.pathspec(scope)),
    ]);
    if (result.code !== 0) throw new SearchRejected(lastLine(result.output));
    // A file in a merge conflict is listed once per side, and untracked files come first.
    return [...new Set(result.output.split("\n").filter((line) => line.length > 0))].sort();
  }

  /**
   * The lines that match `pattern` in the files findFiles lists, each as "path:line:text".
   * `complete` is false when the search printed too much and was cut short.
   */
  async grep(
    input: SearchScope & {
      pattern: string;
      ignoreCase?: boolean | undefined;
      /** Match `pattern` as plain text instead of a POSIX extended regular expression. */
      literal?: boolean | undefined;
      signal?: AbortSignal;
    },
  ): Promise<{ matches: string[]; complete: boolean }> {
    if (/[\0\n]/.test(input.pattern)) {
      throw new SearchRejected("the pattern holds a line break or a NUL byte");
    }
    const result = await tryRunGit(
      [
        "grep",
        "--untracked",
        "-n",
        "-I",
        "--no-color",
        ...(input.ignoreCase ? ["-i"] : []),
        input.literal ? "-F" : "-E",
        "-e",
        input.pattern,
        "--",
        ...(await this.pathspec(input)),
      ],
      {
        cwd: this.root,
        gitEnv: this.options.gitEnv,
        signal: input.signal,
        timeoutMs: SEARCH_TIMEOUT_MS,
        maxOutputChars: SEARCH_MAX_CHARS,
      },
    );
    if (result.timedOut) throw new SearchRejected("the search timed out");
    const cutShort = result.output.length > SEARCH_MAX_CHARS;
    // git grep exits 1 when nothing matches.
    if (!cutShort && result.code !== 0 && result.code !== 1) {
      throw new SearchRejected(lastLine(result.output));
    }
    const matches = result.output.split("\n").filter((line) => line.length > 0);
    // The last line of a search that was cut short may be half a line.
    if (cutShort) matches.pop();
    return { matches, complete: !cutShort };
  }

  /** The git pathspec of a model-supplied scope; none is the whole checkout. */
  private async pathspec(scope: SearchScope): Promise<string[]> {
    const { path, glob } = scope;
    const under =
      path === undefined || resolve(this.root, path) === this.root
        ? ""
        : (await this.resolve(path, "read")).relativePath;
    if (glob === undefined) return under === "" ? [] : [`:(literal)${under}`];
    if (glob.includes("\0")) throw new PathRejected("glob contains a NUL byte");
    // Without a slash a glob names files at any depth, as in "*.ts".
    const pattern = glob.includes("/") ? glob : `**/${glob}`;
    const prefix = under === "" ? "" : `${under.replace(/[\\*?[\]]/g, "\\$&")}/`;
    return [`:(glob)${prefix}${pattern}`];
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
  private async diffStat(ref: string): Promise<{ files: number; lines: number }> {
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

  /** Commits every change in the checkout, concluding a merge in progress; returns the sha. */
  async commit(input: { message: string; author: Author; signal?: AbortSignal }): Promise<string> {
    await this.git(["add", "-A"]);
    await this.git(
      [...identity(input.author), "commit", "-q", "--no-verify", "-m", input.message],
      {
        signal: input.signal,
      },
    );
    return this.revParse("HEAD");
  }

  git(args: string[], options: { signal?: AbortSignal } = {}): Promise<string> {
    return runGit(args, { cwd: this.root, gitEnv: this.options.gitEnv, signal: options.signal });
  }

  /** Runs git and returns its exit code and output instead of throwing on a non-zero exit. */
  tryGit(args: string[], options: { signal?: AbortSignal } = {}): Promise<RunResult> {
    return tryRunGit(args, { cwd: this.root, gitEnv: this.options.gitEnv, signal: options.signal });
  }

  async subject(ref = "HEAD"): Promise<string> {
    return (await this.git(["log", "-1", "--format=%s", ref])).trim();
  }

  async remove(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
}

export interface BlamedLine {
  sha: string;
  /** The commit's subject line. */
  summary: string;
  line: number;
  content: string;
  /** The oldest commit of a shallow clone, which git credits with every older line too. */
  boundary: boolean;
}

const GIT_TIMEOUT_MS = 60_000;

async function isolatedGitEnv(
  extra: () => Promise<Record<string, string>>,
): Promise<Record<string, string>> {
  return {
    ...sandboxEnv(),
    // Isolated from user config so hooks, signing and templates cannot interfere.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...(await extra()),
  };
}

interface GitRunOptions {
  cwd: string;
  gitEnv: () => Promise<Record<string, string>>;
  signal: AbortSignal | undefined;
  timeoutMs?: number;
  maxOutputChars?: number;
}

async function tryRunGit(args: string[], options: GitRunOptions): Promise<RunResult> {
  return run("git", args, {
    cwd: options.cwd,
    env: await isolatedGitEnv(options.gitEnv),
    timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
    signal: options.signal,
    ...(options.maxOutputChars !== undefined ? { maxOutputChars: options.maxOutputChars } : {}),
  });
}

async function runGit(args: string[], options: GitRunOptions): Promise<string> {
  const result = await tryRunGit(args, options);
  if (result.code !== 0) {
    throw new Error(`git ${args[0]} failed: ${lastLine(result.output)}`);
  }
  return result.output;
}

function identity(author: Author): string[] {
  // No hooks run for commits the server makes: a fresh clone has none, and this makes sure.
  return [
    "-c",
    `user.name=${author.name}`,
    "-c",
    `user.email=${author.email}`,
    "-c",
    "core.hooksPath=/dev/null",
  ];
}

export function listPaths(paths: string[]): string {
  return paths.length <= 2
    ? paths.join(", ")
    : `${paths.slice(0, 2).join(", ")} and ${paths.length - 2} more`;
}

function fetchBaseArgs(base: string, depth: number): string[] {
  return [
    "fetch",
    "-q",
    "--depth",
    String(depth),
    "origin",
    `+${base}:refs/remotes/origin/${base}`,
  ];
}

/** The policy from `base`, and the tracked files its commands name, which the agent may not edit. */
async function readRules(git: (args: string[]) => Promise<string>, base: string): Promise<Rules> {
  const policy = await readPolicy(git, base);
  const tracked = new Set((await git(["ls-files"])).split("\n"));
  const commandFiles = new Set([REPO_POLICY_FILE]);
  for (const arg of [...(policy.install?.command ?? []), ...policy.test.command]) {
    const path = posix.normalize(arg);
    if (tracked.has(path)) commandFiles.add(path);
  }
  return { policy, commandFiles };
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
