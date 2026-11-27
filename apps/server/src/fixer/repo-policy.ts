import { posix } from "node:path";
import { z } from "zod";

/** The file a repository carries on its base branch to say how the agent may work there. */
export const REPO_POLICY_FILE = ".oncall-hud.json";

export const POLICY_MAX_BYTES = 64 * 1024;

export const TEST_REPORTS = ["tap", "unittest", "go-test", "vitest", "exit-code"] as const;
export type TestReport = (typeof TEST_REPORTS)[number];

export interface CommandSpec {
  /** Program and arguments, run without a shell. */
  command: string[];
  timeoutMs: number;
}

export interface RepoPolicy {
  /** Where the rules came from, for the prompt and the PR body. */
  source: string;
  /** Undefined when the repository needs no install step. */
  install: CommandSpec | undefined;
  test: CommandSpec & { report: TestReport };
  /** Globs relative to the repo root, on top of the manifests and lockfiles always protected. */
  protectedPaths: string[];
  limits: { maxFiles?: number; maxLines?: number };
}

export const DEFAULT_INSTALL_ARGS = [
  "ci",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--prefer-offline",
];

/** Today's npm behaviour, used when the base branch has no policy file. */
export const DEFAULT_POLICY: RepoPolicy = {
  source: "the default npm rules",
  install: { command: ["npm", ...DEFAULT_INSTALL_ARGS], timeoutMs: 120_000 },
  test: { command: ["npm", "test"], timeoutMs: 60_000, report: "tap" },
  protectedPaths: [],
  limits: {},
};

export class RepoPolicyError extends Error {}

const Command = z
  .array(
    z
      .string()
      .min(1)
      .refine((arg) => !arg.includes("\0"), "must not contain a NUL byte"),
  )
  .min(1)
  .max(64);

const Glob = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (glob) =>
      !glob.startsWith("/") &&
      !glob.includes("\\") &&
      !glob.includes("\0") &&
      !glob.split("/").includes(".."),
    "must be a path relative to the repository root, with / separators and no ..",
  );

const PolicyFile = z.strictObject({
  install: z
    .strictObject({
      command: Command,
      timeoutSeconds: z.int().min(1).max(900).default(120),
    })
    .optional(),
  test: z.strictObject({
    command: Command,
    report: z.enum(TEST_REPORTS),
    timeoutSeconds: z.int().min(1).max(600).default(60),
  }),
  protectedPaths: z.array(Glob).max(100).default([]),
  limits: z
    .strictObject({
      maxFiles: z.int().min(1).max(1000).optional(),
      maxLines: z.int().min(1).max(100_000).optional(),
    })
    .default({}),
});

/** Parses the policy file's text; throws a one-line RepoPolicyError the lens can show. */
export function parseRepoPolicy(text: string, base: string): RepoPolicy {
  const where = `${REPO_POLICY_FILE} on ${base}`;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RepoPolicyError(`${where} is not valid JSON`);
  }
  const parsed = PolicyFile.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") || "the file";
    throw new RepoPolicyError(`${where} is invalid: ${path}: ${issue?.message ?? "invalid"}`);
  }
  const file = parsed.data;
  return {
    source: where,
    install: file.install
      ? { command: file.install.command, timeoutMs: file.install.timeoutSeconds * 1000 }
      : undefined,
    test: {
      command: file.test.command,
      report: file.test.report,
      timeoutMs: file.test.timeoutSeconds * 1000,
    },
    protectedPaths: file.protectedPaths,
    limits: file.limits,
  };
}

function globRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] as string;
    if (char === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * The first protected glob matching `path` or a directory above it, so `migrations` and
 * `migrations/**` both protect every file under migrations/.
 */
export function protectingGlob(policy: RepoPolicy, path: string): string | undefined {
  const parts = posix.normalize(path).split("/");
  const prefixes = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  return policy.protectedPaths.find((glob) => {
    const pattern = globRegExp(glob.replace(/\/+$/, ""));
    return prefixes.some((prefix) => pattern.test(prefix));
  });
}

/** One paragraph for the prompt: what runs and what the agent may not do in this repository. */
export function describePolicy(policy: RepoPolicy): string {
  const lines = [
    `Repository rules (from ${policy.source}):`,
    `- run_tests runs \`${policy.test.command.join(" ")}\`${
      policy.test.report === "exit-code"
        ? "; it reports pass or fail only, so add or change a test file for the regression test"
        : ""
    }.`,
  ];
  if (policy.protectedPaths.length > 0) {
    lines.push(`- You may not edit: ${policy.protectedPaths.join(", ")}.`);
  }
  const { maxFiles, maxLines } = policy.limits;
  if (maxFiles !== undefined || maxLines !== undefined) {
    const parts = [
      ...(maxFiles !== undefined ? [`${maxFiles} files`] : []),
      ...(maxLines !== undefined ? [`${maxLines} changed lines`] : []),
    ];
    lines.push(`- The whole change, tests included, may touch at most ${parts.join(" and ")}.`);
  }
  return lines.join("\n");
}
