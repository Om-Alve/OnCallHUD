import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseTapSummary, type TestSummary, tapFailures } from "./tap";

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

/** Only what npm and node need; no tokens or keys reach code that runs in the workspace. */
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

export interface TestRun extends TestSummary {
  ok: boolean;
  failures: string;
  timedOut: boolean;
}

export class PathRejected extends Error {}

const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
]);
const PROTECTED_FILES = new Set(["package.json", ".npmrc", ...LOCKFILES]);

export function isTestFile(path: string): boolean {
  return /(^|\/)(test|tests|__tests__)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

export interface WorkspaceOptions {
  /** Extra git environment, e.g. authentication for the remote; asked for before each command. */
  gitEnv: () => Promise<Record<string, string>>;
  installArgs?: string[];
  testTimeoutMs?: number;
  /** Where checkouts are made; the system temp directory by default. */
  parentDir?: string;
}

export const DEFAULT_INSTALL_ARGS = [
  "ci",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--prefer-offline",
];

export class Workspace {
  private constructor(
    readonly root: string,
    private readonly options: WorkspaceOptions,
  ) {}

  /** Shallow-clones `branch` into a new temp directory; also fetches `base` when it differs. */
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
    const workspace = new Workspace(root, input.options);
    await workspace.git(
      ["clone", "-q", "--depth", "20", "--branch", input.branch, input.remoteUrl, root],
      { cwd: tmpdir(), signal: input.signal },
    );
    if (input.branch !== input.base) {
      await workspace.git(
        [
          "fetch",
          "-q",
          "--depth",
          "20",
          "origin",
          `${input.base}:refs/remotes/origin/${input.base}`,
        ],
        { signal: input.signal },
      );
    }
    return workspace;
  }

  async install(signal?: AbortSignal): Promise<void> {
    const result = await run("npm", this.options.installArgs ?? DEFAULT_INSTALL_ARGS, {
      cwd: this.root,
      env: sandboxEnv(),
      timeoutMs: 120_000,
      signal,
    });
    if (result.code !== 0) {
      const npmError = result.output.split("\n").find((line) => /^npm (ERR!|error) /.test(line));
      throw new Error(`npm ci failed: ${npmError?.trim() ?? lastLine(result.output)}`);
    }
  }

  async runTests(signal?: AbortSignal): Promise<TestRun> {
    const result = await run("npm", ["test"], {
      cwd: this.root,
      env: sandboxEnv(),
      timeoutMs: this.options.testTimeoutMs ?? 60_000,
      signal,
    });
    const summary = parseTapSummary(result.output) ?? { passed: 0, failed: 0, total: 0 };
    const ok =
      result.code === 0 &&
      summary.total > 0 &&
      summary.failed === 0 &&
      summary.passed === summary.total;
    const failures = ok
      ? ""
      : tapFailures(result.output) ||
        (result.timedOut ? "the test run timed out" : result.output.slice(-2000));
    return { ...summary, ok, failures, timedOut: result.timedOut };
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
      if (parts.includes("node_modules")) throw new PathRejected(`${path} is inside node_modules`);
      if (PROTECTED_FILES.has(basename(relativePath))) {
        throw new PathRejected(
          `${basename(relativePath)} may not be changed: no dependency or script changes`,
        );
      }
    }
    return { absolute, relativePath: parts.join("/") };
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

  async git(args: string[], options: { cwd?: string; signal?: AbortSignal } = {}): Promise<string> {
    const result = await run("git", args, {
      cwd: options.cwd ?? this.root,
      env: {
        ...sandboxEnv(),
        // Isolated from user config so hooks, signing and templates cannot interfere.
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        ...(await this.options.gitEnv()),
      },
      timeoutMs: 60_000,
      signal: options.signal,
    });
    if (result.code !== 0) {
      throw new Error(`git ${args[0]} failed: ${lastLine(result.output)}`);
    }
    return result.output;
  }

  async remove(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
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
