import type Anthropic from "@anthropic-ai/sdk";
import { FIX_MAX_CHARS, ROOT_CAUSE_MAX_CHARS } from "@oncall-hud/protocol";
import { z } from "zod";
import type { TestRun } from "./test-report";
import { isTestFile, PathRejected, type Workspace } from "./workspace";

export interface ModelReply {
  content: Anthropic.ContentBlock[];
  stop_reason: Anthropic.StopReason | null;
  usage?: { input: number; cacheRead: number; output: number };
}

/** The one thing the loop needs from Claude; tests script it turn by turn. */
export interface Model {
  next(input: {
    system: string;
    tools: Anthropic.Tool[];
    messages: Anthropic.MessageParam[];
    signal: AbortSignal;
  }): Promise<ModelReply>;
}

export interface Submission {
  rootCauseOneLiner: string;
  proposedFixOneLiner: string;
  prTitle: string;
  prSummary: string;
  /** The commit the agent says introduced the bug, as it wrote it; checked before it is used. */
  suspectCommit?: string;
}

export interface SubmitRules {
  /** Ref the branch is compared against to prove a source file changed. */
  baseRef: string;
  /** Test count before this run's edits. */
  testsBefore: number | Promise<number>;
  /** Diagnose requires a new test (count goes up); a tweak only must not lose one. */
  requireAddedTest: boolean;
  /** Files a merge left with conflict markers, which must be resolved before submitting. */
  conflicted?: string[];
}

export interface AgentResult {
  submission: Submission;
  tests: TestRun;
  turns: number;
}

export class AgentFailed extends Error {}

const SUBMIT = "submit";

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "read_file",
    description: "Read a UTF-8 file from the repository. Paths are relative to the repo root.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "replace_in_file",
    description:
      "Replace one exact occurrence of `old` with `new` in a file. `old` must appear exactly once; include enough surrounding lines to make it unique. Do not include line-number prefixes.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        old: { type: "string" },
        new: { type: "string" },
      },
      required: ["path", "old", "new"],
    },
  },
  {
    name: "write_file",
    description: "Create or overwrite a file with the full content given.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  {
    name: "run_tests",
    description:
      "Run the repository's test suite with the command its rules name. Returns passed and total counts, or pass or fail when the runner gives no count, and the failing tests.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: SUBMIT,
    description: `Finish. Only accepted when the last run_tests came after your last edit and passed completely, the suite has more tests than before your edits (or, for a revision, no fewer), and a non-test source file differs from main. rootCauseOneLiner: at most ${ROOT_CAUSE_MAX_CHARS} characters. proposedFixOneLiner: at most ${FIX_MAX_CHARS} characters.`,
    input_schema: {
      type: "object",
      properties: {
        rootCauseOneLiner: { type: "string" },
        proposedFixOneLiner: { type: "string" },
        prTitle: { type: "string" },
        prSummary: { type: "string" },
      },
      required: ["rootCauseOneLiner", "proposedFixOneLiner", "prTitle", "prSummary"],
    },
  },
];

const ReadInput = z.object({ path: z.string().min(1) });
const ReplaceInput = z.object({ path: z.string().min(1), old: z.string().min(1), new: z.string() });
const WriteInput = z.object({ path: z.string().min(1), content: z.string() });
const SubmitInput = z.object({
  rootCauseOneLiner: z.string().trim().min(1),
  proposedFixOneLiner: z.string().trim().min(1),
  prTitle: z.string().trim().min(1).max(120),
  prSummary: z.string().trim().min(1).max(4000),
  suspectCommit: z.string().trim().max(64).optional(),
});

/** The tools with `submit` also taking the commit that introduced the bug, for a diagnosis. */
export const DIAGNOSE_TOOLS: Anthropic.Tool[] = TOOLS.map((tool) =>
  tool.name === SUBMIT
    ? {
        ...tool,
        input_schema: {
          ...tool.input_schema,
          properties: {
            ...(tool.input_schema.properties as Record<string, unknown>),
            suspectCommit: {
              type: "string",
              description:
                "Optional. The sha of the commit in git_log that introduced this bug, only when blame shows it wrote the lines your fix changes and its diff shows it brought in the faulty behaviour. Omit it when unsure.",
            },
          },
        },
      }
    : tool,
);

const MAX_READ_CHARS = 40_000;

const CONFLICT_MARKER = /^(<{7} |={7}$|>{7} )/m;

class ToolError extends Error {}

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count++;
  return count;
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown, tool: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ToolError(`invalid ${tool} input: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function describeTests(run: TestRun): string {
  const timedOut = run.timedOut ? " (timed out)" : "";
  const head = run.counted
    ? `passed ${run.passed}/${run.total}, failed ${run.failed}${timedOut}`
    : `${run.ok ? "passed" : "failed"}${timedOut} (the runner gives no test count)`;
  return run.ok ? head : `${head}\n${run.failures}`;
}

/** One agent session over a workspace: tool execution plus the submit rules. */
class Session {
  private step = 0;
  private lastEditStep = -1;
  private lastTest: { step: number; run: TestRun } | undefined;
  private edits = 0;

  constructor(
    private readonly workspace: Workspace,
    private readonly rules: SubmitRules,
    private readonly signal: AbortSignal,
    // Resolves once dependencies are installed and the suite was counted, before any edit.
    private readonly ready: Promise<void>,
  ) {}

  /** Returns the tool result text, or a submission when submit passed every rule. */
  async execute(
    name: string,
    input: unknown,
  ): Promise<{ text: string } | { submission: Submission; tests: TestRun }> {
    this.step++;
    switch (name) {
      case "read_file": {
        const { path } = parseInput(ReadInput, input, name);
        const content = await this.guard(() => this.workspace.readFile(path));
        return {
          text:
            content.length > MAX_READ_CHARS
              ? `${content.slice(0, MAX_READ_CHARS)}\n…(truncated)`
              : content,
        };
      }
      case "replace_in_file": {
        const { path, old, new: replacement } = parseInput(ReplaceInput, input, name);
        await this.ready;
        const content = await this.guard(() => this.workspace.readFile(path));
        const count = occurrences(content, old);
        if (count !== 1) {
          throw new ToolError(
            `\`old\` occurs ${count} times in ${path}; it must occur exactly once. Copy it exactly from the file, without line-number prefixes.`,
          );
        }
        const index = content.indexOf(old);
        const updated = content.slice(0, index) + replacement + content.slice(index + old.length);
        await this.guard(() => this.workspace.writeFile(path, updated));
        this.markEdit();
        return { text: `replaced 1 occurrence in ${path}` };
      }
      case "write_file": {
        const { path, content } = parseInput(WriteInput, input, name);
        await this.ready;
        const written = await this.guard(() => this.workspace.writeFile(path, content));
        this.markEdit();
        return { text: `wrote ${written} (${content.length} chars)` };
      }
      case "run_tests": {
        await this.ready;
        const run = await this.workspace.runTests(this.signal);
        this.lastTest = { step: this.step, run };
        return { text: describeTests(run) };
      }
      case SUBMIT: {
        const submission = parseInput(SubmitInput, input, name);
        const tests = await this.checkSubmit(submission);
        return { submission, tests };
      }
      default:
        throw new ToolError(
          `unknown tool ${name}; the tools are ${TOOLS.map((t) => t.name).join(", ")}`,
        );
    }
  }

  private markEdit(): void {
    this.lastEditStep = this.step;
    this.edits++;
  }

  private async guard<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof PathRejected) throw new ToolError(`rejected: ${error.message}`);
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new ToolError("no such file");
      }
      throw error;
    }
  }

  private async checkSubmit(submission: Submission): Promise<TestRun> {
    const problems: string[] = [];
    const testsBefore = await this.rules.testsBefore;
    const cause = submission.rootCauseOneLiner.length;
    if (cause > ROOT_CAUSE_MAX_CHARS) {
      problems.push(
        `rootCauseOneLiner is ${cause} characters; the limit is ${ROOT_CAUSE_MAX_CHARS}`,
      );
    }
    const fix = submission.proposedFixOneLiner.length;
    if (fix > FIX_MAX_CHARS) {
      problems.push(`proposedFixOneLiner is ${fix} characters; the limit is ${FIX_MAX_CHARS}`);
    }
    if (this.edits === 0) problems.push("you have not changed any file in this session");
    const last = this.lastTest;
    if (!last || last.step < this.lastEditStep) {
      problems.push("run_tests after your last edit before submitting");
    } else if (!last.run.ok) {
      problems.push(
        `the last test run did not pass completely (${describeTests(last.run).split("\n")[0]})`,
      );
    } else if (last.run.counted) {
      if (this.rules.requireAddedTest && last.run.total <= testsBefore) {
        problems.push(
          `the suite has ${last.run.total} tests, as many as before your edits (${testsBefore}); add a test that fails without the fix`,
        );
      } else if (!this.rules.requireAddedTest && last.run.total < testsBefore) {
        problems.push(
          `the suite has ${last.run.total} tests, fewer than before (${testsBefore}); do not remove tests`,
        );
      }
    }
    const changed = await this.workspace.changedFiles(this.rules.baseRef);
    if (!changed.some((path) => !isTestFile(path))) {
      problems.push("no non-test source file differs from main; the fix must change source code");
    }
    // Without a count, a changed test file stands in for the test-count rules above.
    if (last && !last.run.counted && this.rules.requireAddedTest && !changed.some(isTestFile)) {
      problems.push(
        "no test file differs from main; the test runner gives no count, so add the regression test to a test file",
      );
    }
    problems.push(...(await this.workspace.limitProblems(this.rules.baseRef)));
    for (const path of this.rules.conflicted ?? []) {
      const content = await this.workspace.readFile(path).catch(() => "");
      if (CONFLICT_MARKER.test(content)) {
        problems.push(`${path} still holds conflict markers; resolve them`);
      }
    }
    if (problems.length > 0 || !last) {
      throw new ToolError(`submit rejected: ${problems.join("; ")}`);
    }
    return last.run;
  }
}

export interface RunAgentInput {
  model: Model;
  workspace: Workspace;
  system: string;
  firstMessage: string;
  rules: SubmitRules;
  maxTurns: number;
  signal: AbortSignal;
  ready?: Promise<void>;
  /** Offer `submit` the suspect commit field (DIAGNOSE_TOOLS); otherwise it is dropped. */
  askSuspect?: boolean;
  onTurn?: (turn: number, reply: ModelReply) => void;
  onTool?: (name: string, result: { ok: boolean; text: string }) => void;
}

export async function runAgent(input: RunAgentInput): Promise<AgentResult> {
  const session = new Session(
    input.workspace,
    input.rules,
    input.signal,
    input.ready ?? Promise.resolve(),
  );
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: input.firstMessage }];
  for (let turn = 1; turn <= input.maxTurns; turn++) {
    if (input.signal.aborted) throw abortError(input.signal);
    const reply = await input.model.next({
      system: input.system,
      tools: input.askSuspect ? DIAGNOSE_TOOLS : TOOLS,
      messages,
      signal: input.signal,
    });
    input.onTurn?.(turn, reply);
    if (reply.stop_reason === "refusal") throw new AgentFailed("The model declined the task");
    if (reply.stop_reason === "max_tokens") {
      throw new AgentFailed("The model reply hit max_tokens before finishing");
    }
    messages.push({ role: "assistant", content: reply.content });
    const uses = reply.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );
    if (uses.length === 0) {
      messages.push({
        role: "user",
        content:
          "No one will reply to text. Act now with the tools: make the edits, run_tests and submit in one turn.",
      });
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    let skipping = false;
    for (const use of uses) {
      if (skipping) {
        results.push(toolResult(use.id, "not run: an earlier call in this turn failed", true));
        continue;
      }
      // A reply that arrives after an abort must not edit a checkout that is being removed.
      if (input.signal.aborted) throw abortError(input.signal);
      try {
        const outcome = await session.execute(use.name, use.input);
        if ("submission" in outcome) {
          input.onTool?.(use.name, { ok: true, text: "accepted" });
          const { suspectCommit, ...submission } = outcome.submission;
          return {
            submission:
              input.askSuspect && suspectCommit ? { ...submission, suspectCommit } : submission,
            tests: outcome.tests,
            turns: turn,
          };
        }
        input.onTool?.(use.name, { ok: true, text: outcome.text });
        results.push(toolResult(use.id, outcome.text, false));
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        input.onTool?.(use.name, { ok: false, text: error.message });
        results.push(toolResult(use.id, error.message, true));
        // Later calls in the same turn were planned assuming this one worked.
        skipping = true;
      }
    }
    messages.push({ role: "user", content: results });
  }
  throw new AgentFailed(`Agent gave up: no accepted fix after ${input.maxTurns} model turns`);
}

function toolResult(id: string, content: string, isError: boolean): Anthropic.ToolResultBlockParam {
  return { type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) };
}

export function abortError(signal: AbortSignal): AgentFailed {
  const reason: unknown = signal.reason;
  if (reason instanceof AgentFailed) return reason;
  return new AgentFailed(reason instanceof Error ? reason.message : "Agent run was aborted");
}
