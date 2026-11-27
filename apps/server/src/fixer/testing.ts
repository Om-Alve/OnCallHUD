// Test support: local bare repositories as remotes and a model that replays scripted turns.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, Message, TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { AgentModel } from "./agent";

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
  commitAll(work, files, "init");
  git(["clone", "-q", "--bare", work, bare], root);
  return bare;
}

function commitAll(work: string, files: Record<string, string>, message: string): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), content);
  }
  git(["add", "-A"], work);
  git(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message], work);
}

/**
 * Commits `files` with `message` on `branch` of the bare repo, creating the branch from `from`
 * (main by default) when it does not exist, and pushes it. Returns the new commit's sha.
 */
export function commitTo(
  bare: string,
  input: { branch?: string; from?: string; files: Record<string, string>; message: string },
): string {
  const branch = input.branch ?? "main";
  const work = join(tempRoot("oncall-test-commit-"), "work");
  git(["clone", "-q", bare, work], tmpdir());
  const exists = git(["ls-remote", "--heads", "origin", branch], work).trim() !== "";
  git(
    ["checkout", "-q", ...(exists ? [branch] : ["-b", branch, `origin/${input.from ?? "main"}`])],
    work,
  );
  commitAll(work, input.files, input.message);
  git(["push", "-q", "origin", branch], work);
  return git(["rev-parse", "HEAD"], work).trim();
}

/** Branch names of the bare repo, sorted. */
export function branches(bare: string): string[] {
  return git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], bare)
    .split("\n")
    .filter(Boolean)
    .sort();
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

export function policyFile(policy: unknown): string {
  return `${JSON.stringify(policy, null, 2)}\n`;
}

/** A Python package tested with the standard library's unittest; no install step. */
export const PYTHON_REPO: Record<string, string> = {
  ".oncall-hud.json": policyFile({
    test: {
      command: ["python3", "-m", "unittest", "discover", "-s", "tests", "-t", "."],
      report: "unittest",
      timeoutSeconds: 30,
    },
    protectedPaths: ["tests/__init__.py"],
    limits: { maxFiles: 3, maxLines: 20 },
  }),
  ".gitignore": "__pycache__/\n",
  "pricing/__init__.py": "",
  "pricing/cart.py": 'def first_price(items):\n    return items[0]["price"]\n',
  "tests/__init__.py": "",
  "tests/test_cart.py": `import unittest

from pricing.cart import first_price


class FirstPriceTest(unittest.TestCase):
    def test_reads_the_first_price(self):
        self.assertEqual(first_price([{"price": 5}]), 5)
`,
};

/** Shell functions tested by a script whose only verdict is its exit code. */
export const SHELL_REPO: Record<string, string> = {
  ".oncall-hud.json": policyFile({
    test: { command: ["sh", "run-tests.sh"], report: "exit-code", timeoutSeconds: 30 },
  }),
  "run-tests.sh": 'set -e\nfor test in tests/*.sh; do sh "$test"; done\necho "all passed"\n',
  "lib/greet.sh": "greet() {\n  printf 'Hello, %s!\\n' \"$1\"\n}\n",
  "tests/greet_test.sh":
    '. ./lib/greet.sh\n[ "$(greet Ann)" = "Hello, Ann!" ] || { echo "greet Ann failed"; exit 1; }\n',
};

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({
  name,
  input,
});

const testModels = createModels();
const fauxProviders: string[] = [];
let fauxCount = 0;

/** Deletes the faux provider of every model this module created. */
export function removeTestModels(): void {
  for (const id of fauxProviders.splice(0)) testModels.deleteProvider(id);
}

/** A model on a faux provider of its own that answers each request with `reply`. */
function fauxModel(
  reply: (context: TranscriptContext, signal: AbortSignal | undefined) => Promise<AssistantMessage>,
): AgentModel {
  // Its own provider: a faux provider's response queue is one flow of requests.
  const provider = `scripted-${++fauxCount}`;
  const faux = fauxProvider({ provider });
  testModels.setProvider(faux.provider);
  fauxProviders.push(provider);
  const step = (context: TranscriptContext, options: { signal?: AbortSignal } | undefined) => {
    // The queue gives one response per request; the step puts itself back for the next.
    faux.appendResponses([step]);
    return reply(context, options?.signal);
  };
  faux.setResponses([step]);
  return { models: testModels, ref: { provider, modelId: faux.getModel().id } };
}

/** Replays one list of tool calls per turn and records what the loop sent back. */
export class ScriptedModel implements AgentModel {
  readonly requests: Message[][] = [];
  readonly models;
  readonly ref: ModelRef;
  private turn = 0;

  constructor(private readonly turns: ToolCall[][]) {
    ({ models: this.models, ref: this.ref } = fauxModel(async (context) => {
      this.requests.push(structuredClone(context.messages));
      const calls = this.turns[this.turn] ?? this.turns.at(-1) ?? [];
      const turn = this.turn++;
      if (calls.length === 0) return fauxAssistantMessage([fauxText("No tool call this turn.")]);
      return fauxAssistantMessage(
        calls.map((tool, index) =>
          fauxToolCall(tool.name, tool.input as Parameters<typeof fauxToolCall>[1], {
            id: `toolu_${turn}_${index}`,
          }),
        ),
        { stopReason: "toolUse" },
      );
    }));
  }

  /** The tool results the loop sent after the given turn (0-based). */
  resultsAfter(turn: number): { content: string; isError: boolean }[] {
    const messages = this.requests[turn + 1] ?? [];
    const results: { content: string; isError: boolean }[] = [];
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message?.role !== "toolResult") break;
      const content = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
      results.unshift({ content: content.join(""), isError: message.isError });
    }
    return results;
  }
}

/** Waits until a model call arrives, then never answers until the call is aborted. */
export class HangingModel implements AgentModel {
  called = false;
  readonly models;
  readonly ref: ModelRef;

  constructor() {
    ({ models: this.models, ref: this.ref } = fauxModel(async (_context, signal) => {
      this.called = true;
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return fauxAssistantMessage([]);
    }));
  }
}

/** The text of a request's first user message: the message the run started with. */
export function firstMessage(request: Message[] | undefined): string {
  const first = request?.find((message) => message.role === "user");
  if (!first) return "";
  if (typeof first.content === "string") return first.content;
  return first.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}
