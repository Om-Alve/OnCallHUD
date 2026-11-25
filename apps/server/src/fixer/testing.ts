// Test support: local bare repositories as remotes and a model that replays scripted turns.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import type { Model, ModelReply } from "./agent";

const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** Deletes every repository this module created. */
export function removeTestRepos(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

const ISOLATED_GIT = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

export function git(args: string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, env: ISOLATED_GIT, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A bare repo with one commit on main holding `files`. Returns the bare repo path. */
export function bareRepo(files: Record<string, string>): string {
  const root = tempRoot("oncall-test-remote-");
  const work = join(root, "work");
  const bare = join(root, "remote.git");
  mkdirSync(work);
  git(["init", "-q", "-b", "main", work], root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), content);
  }
  git(["add", "-A"], work);
  git(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"], work);
  git(["clone", "-q", "--bare", work, bare], root);
  return bare;
}

/** A bare repo with the real checkout-api demo history, built by its build-history.sh. */
export function demoBareRepo(): string {
  const root = tempRoot("oncall-test-demo-");
  const bare = join(root, "remote.git");
  git(["init", "-q", "--bare", "-b", "main", bare], root);
  const script = fileURLToPath(
    new URL("../../../../demo/checkout-api/scripts/build-history.sh", import.meta.url),
  );
  const result = spawnSync("bash", [script, bare, "main"], {
    env: { ...ISOLATED_GIT, DEMO_REPO_GUARD: root },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`build-history.sh: ${result.stderr}`);
  return bare;
}

export const TINY_REPO: Record<string, string> = {
  "package.json": `${JSON.stringify(
    {
      name: "tiny",
      version: "1.0.0",
      private: true,
      type: "module",
      scripts: { test: 'node --test --test-reporter=tap "test/**/*.test.mjs"' },
    },
    null,
    2,
  )}\n`,
  "package-lock.json": `${JSON.stringify(
    {
      name: "tiny",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "tiny", version: "1.0.0" } },
    },
    null,
    2,
  )}\n`,
  "src/first.mjs": "export function firstPrice(items) {\n  return items[0].price;\n}\n",
  "test/first.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";
import { firstPrice } from "../src/first.mjs";

test("reads the first price", () => {
  assert.equal(firstPrice([{ price: 5 }]), 5);
});
`,
};

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({
  name,
  input,
});

/** Replays one list of tool calls per turn and records what the loop sent back. */
export class ScriptedModel implements Model {
  readonly requests: Anthropic.MessageParam[][] = [];
  private turn = 0;

  constructor(private readonly turns: ToolCall[][]) {}

  async next(input: { messages: Anthropic.MessageParam[] }): Promise<ModelReply> {
    this.requests.push(structuredClone(input.messages));
    const calls = this.turns[this.turn] ?? this.turns.at(-1) ?? [];
    const turn = this.turn++;
    return {
      stop_reason: "tool_use",
      content: calls.map((tool, index) => ({
        type: "tool_use",
        id: `toolu_${turn}_${index}`,
        name: tool.name,
        input: tool.input,
        caller: { type: "direct" },
      })),
    };
  }

  /** The tool results the loop sent after the given turn (0-based). */
  resultsAfter(turn: number): { content: string; isError: boolean }[] {
    const messages = this.requests[turn + 1];
    const last = messages?.at(-1);
    if (!last || typeof last.content === "string") return [];
    return last.content.flatMap((block) =>
      block.type === "tool_result"
        ? [{ content: String(block.content), isError: block.is_error === true }]
        : [],
    );
  }
}
