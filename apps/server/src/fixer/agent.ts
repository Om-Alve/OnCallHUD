import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
  type AfterToolsDecision,
  createRegistry,
  defineExtension,
  defineTask,
  defineTool,
  type Extension,
  GenerationTask,
  Harness,
  hook,
  hookTask,
  MemoryStorage,
  type ModelRef,
  section,
  type ToolExecutionResult,
  ToolTask,
} from "@earendil-works/pi-durable";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { FIX_MAX_CHARS, ROOT_CAUSE_MAX_CHARS } from "@oncall-hud/protocol";
import { z } from "zod";
import type { TestRun } from "./test-report";
import { isTestFile, PathRejected, SearchRejected, type Workspace } from "./workspace";

/** The model the agent runs on: pi-ai's models, which one of them, and hooks for its requests. */
export interface AgentModel {
  models: Models;
  ref: ModelRef;
  extension?: Extension;
}

/** One model response, as the logs report it. */
export interface TurnReport {
  stopReason: string;
  tools: string[];
  usage: { input: number; cacheRead: number; output: number };
}

interface Submission {
  rootCauseOneLiner: string;
  proposedFixOneLiner: string;
  prTitle: string;
  prSummary: string;
  /** The commit the agent says introduced the bug, as it wrote it; checked before it is used. */
  suspectCommit?: string;
}

interface SubmitRules {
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

const MAX_READ_CHARS = 40_000;
const MAX_MATCHES = 100;
const MAX_MATCH_CHARS = 240;
const MAX_LISTED = 200;

const TOOLS = [
  {
    name: "read_file",
    description:
      "Read a UTF-8 file from the repository. Paths are relative to the repo root. A long file comes back in part, with the line to read on from; pass `offset` (the first line, from 1) and `limit` (how many lines) to read a part of it.",
    parameters: obj(
      { path: str(), offset: opt(int({ minimum: 1 })), limit: opt(int({ minimum: 1 })) },
      { open: true },
    ),
  },
  {
    name: "grep",
    description: `Search the repository's files for a POSIX extended regular expression (no \\d, \\w or lookaround). Returns each matching line as path:line:text, at most ${MAX_MATCHES}. Narrow the search with \`path\` (a file or directory) or \`glob\` (such as *.ts or src/**/*.test.ts). Set \`literal\` to match plain text.`,
    parameters: obj(
      {
        pattern: str(),
        path: opt(str()),
        glob: opt(str()),
        ignoreCase: opt(bool()),
        literal: opt(bool()),
      },
      { open: true },
    ),
  },
  {
    name: "list_files",
    description: `List the repository's files, at most ${MAX_LISTED}. Narrow the list with \`path\` (a directory) or \`glob\` (such as *.ts or src/**/*.test.ts).`,
    parameters: obj({ path: opt(str()), glob: opt(str()) }, { open: true }),
  },
  {
    name: "replace_in_file",
    description:
      "Replace one exact occurrence of `old` with `new` in a file. `old` must appear exactly once; include enough surrounding lines to make it unique. Do not include line-number prefixes.",
    parameters: obj({ path: str(), old: str(), new: str() }, { open: true }),
  },
  {
    name: "write_file",
    description: "Create or overwrite a file with the full content given.",
    parameters: obj({ path: str(), content: str() }, { open: true }),
  },
  {
    name: "run_tests",
    description:
      "Run the repository's test suite with the command its rules name. Returns passed and total counts, or pass or fail when the runner gives no count, and the failing tests.",
    parameters: obj({}, { open: true }),
  },
  {
    name: SUBMIT,
    description: `Finish. Only accepted when the last run_tests came after your last edit and passed completely, the suite has more tests than before your edits (or, for a revision, no fewer), and a non-test source file differs from main. rootCauseOneLiner: at most ${ROOT_CAUSE_MAX_CHARS} characters. proposedFixOneLiner: at most ${FIX_MAX_CHARS} characters.`,
    parameters: obj(
      { rootCauseOneLiner: str(), proposedFixOneLiner: str(), prTitle: str(), prSummary: str() },
      { open: true },
    ),
  },
];

/** `submit` also taking the commit that introduced the bug, for a diagnosis. */
const DIAGNOSE_SUBMIT = obj(
  {
    rootCauseOneLiner: str(),
    proposedFixOneLiner: str(),
    prTitle: str(),
    prSummary: str(),
    suspectCommit: opt(
      str({
        description:
          "Optional. The sha of the commit in git_log that introduced this bug, only when blame shows it wrote the lines your fix changes and its diff shows it brought in the faulty behaviour. Omit it when unsure.",
      }),
    ),
  },
  { open: true },
);

const ReadInput = z.object({
  path: z.string().min(1),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).optional(),
});
const ScopeInput = z.object({
  path: z.string().min(1).optional(),
  glob: z.string().min(1).optional(),
});
const GrepInput = ScopeInput.extend({
  pattern: z.string().min(1),
  ignoreCase: z.boolean().optional(),
  literal: z.boolean().optional(),
});
const ReplaceInput = z.object({ path: z.string().min(1), old: z.string().min(1), new: z.string() });
const WriteInput = z.object({ path: z.string().min(1), content: z.string() });
const SubmitInput = z.object({
  rootCauseOneLiner: z.string().trim().min(1),
  proposedFixOneLiner: z.string().trim().min(1),
  prTitle: z.string().trim().min(1).max(120),
  prSummary: z.string().trim().min(1).max(4000),
  suspectCommit: z.string().trim().max(64).optional(),
});

const CONFLICT_MARKER = /^(<{7} |={7}$|>{7} )/m;

class ToolError extends Error {}

/** The part of a file read_file returns: all of a short file, else whole lines and where to read on. */
function page(content: string, offset: number | undefined, limit: number | undefined): string {
  if (offset === undefined && limit === undefined && content.length <= MAX_READ_CHARS) {
    return content;
  }
  const lines = content.replace(/\n$/, "").split("\n");
  const first = offset ?? 1;
  if (first > lines.length) {
    throw new ToolError(
      `offset ${first} is past the end of the file, which has ${lines.length} lines`,
    );
  }
  const shown: string[] = [];
  let chars = 0;
  for (const line of lines.slice(first - 1, limit === undefined ? undefined : first - 1 + limit)) {
    if (shown.length > 0 && chars + line.length > MAX_READ_CHARS) break;
    shown.push(line.slice(0, MAX_READ_CHARS));
    chars += line.length + 1;
  }
  const last = first + shown.length - 1;
  const more = last < lines.length ? `; read on with offset ${last + 1}` : "";
  return `${shown.join("\n")}\n…(lines ${first}-${last} of ${lines.length}${more})`;
}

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

function describeTests(run: TestRun): string {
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
        const { path, offset, limit } = parseInput(ReadInput, input, name);
        const content = await this.guard(() => this.workspace.readFile(path));
        return { text: page(content, offset, limit) };
      }
      case "grep": {
        const query = parseInput(GrepInput, input, name);
        const { matches, complete } = await this.guard(() =>
          this.workspace.grep({ ...query, signal: this.signal }),
        );
        if (matches.length === 0 && complete) return { text: "no matches" };
        const shown = matches
          .slice(0, MAX_MATCHES)
          .map((match) => match.slice(0, MAX_MATCH_CHARS))
          .join("\n");
        const left = matches.length - MAX_MATCHES;
        if (left <= 0 && complete) return { text: shown };
        const more =
          left > 0 ? `${complete ? "" : "more than "}${left} more matches` : "more matches";
        return { text: `${shown}\n…(${more}; narrow the search with path or glob)` };
      }
      case "list_files": {
        const scope = parseInput(ScopeInput, input, name);
        const files = await this.guard(() => this.workspace.findFiles(scope));
        if (files.length === 0) return { text: "no files match" };
        const shown = files.slice(0, MAX_LISTED).join("\n");
        const left = files.length - MAX_LISTED;
        return {
          text: left > 0 ? `${shown}\n…(${left} more files; narrow with path or glob)` : shown,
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
      if (error instanceof SearchRejected) throw new ToolError(`search failed: ${error.message}`);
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
  model: AgentModel;
  workspace: Workspace;
  system: string;
  firstMessage: string;
  rules: SubmitRules;
  maxTurns: number;
  signal: AbortSignal;
  ready?: Promise<void>;
  /** Offer `submit` the suspect commit field (DIAGNOSE_SUBMIT); otherwise it is dropped. */
  askSuspect?: boolean;
  onTurn?: (turn: number, reply: TurnReport) => void;
  onTool?: (name: string, result: { ok: boolean; text: string }) => void;
}

/** What one run has come to so far: the tools and hooks write it, and it is the run's verdict. */
interface RunState {
  /** Model responses so far; error responses Durable retries do not count. */
  responses: number;
  /** The latest response's tool calls, and why the rest of them do not run once one failed or submit was accepted. */
  round: { calls: Set<string>; skip?: string };
  result?: AgentResult;
  failure?: Error;
}

const NUDGE =
  "No one will reply to text. Act now with the tools: make the edits, run_tests and submit in one turn.";
const SKIPPED = "not run: an earlier call in this turn failed";
const RUN_ENDED = "not run: the run has ended";

/** Completes with `terminate`, which an afterTools hook asks for to end the run after its round. */
const EndRun = defineTask<null, { phase: "end" }, AfterToolsDecision>({
  name: "fixer.end-run",
  version: 1,
  initial: () => ({ phase: "end" }),
  phases: {
    end: (_task, runtime, context) =>
      runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true } },
        }),
        context,
      ),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

const text = (value: string) => [{ type: "text" as const, text: value }];

function resultText(result: ToolExecutionResult): string {
  const output = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []));
  if (output.length > 0) return output.join("");
  return (result.diagnostics ?? []).map((diagnostic) => diagnostic.message).join("; ");
}

function hasCode(result: ToolExecutionResult, ...codes: string[]): boolean {
  return (result.diagnostics ?? []).some((d) => d.code !== undefined && codes.includes(d.code));
}

/** The tools and the loop rules of one run, over its session and its state. */
function fixerExtension(input: RunAgentInput, session: Session, state: RunState): Extension {
  const gaveUp = () =>
    new AgentFailed(`Agent gave up: no accepted fix after ${input.maxTurns} model turns`);
  const tools = TOOLS.map((tool) =>
    defineTool({
      ...tool,
      ...(tool.name === SUBMIT && input.askSuspect ? { parameters: DIAGNOSE_SUBMIT } : {}),
      executionMode: "sequential",
      // The tools bound their own output.
      outputLimits: { maxBytes: Number.MAX_SAFE_INTEGER, maxLines: Number.MAX_SAFE_INTEGER },
      execute: async (args: unknown): Promise<ToolExecutionResult> => {
        // A reply that arrives after an abort must not edit a checkout that is being removed.
        if (input.signal.aborted) throw abortError(input.signal);
        // Held here as well as in the hooks: the tree a submit was accepted on is the tree that
        // is committed, so nothing may run after it, whatever the Harness schedules.
        if (state.result !== undefined || state.failure !== undefined) {
          return { output: text(RUN_ENDED), isError: true };
        }
        try {
          const outcome = await session.execute(tool.name, args);
          if (!("submission" in outcome)) return { output: text(outcome.text) };
          const { suspectCommit, ...submission } = outcome.submission;
          state.result = {
            submission:
              input.askSuspect && suspectCommit ? { ...submission, suspectCommit } : submission,
            tests: outcome.tests,
            turns: state.responses,
          };
          state.round.skip = "not run: submit was accepted";
          return { output: text("accepted") };
        } catch (error) {
          // Returned, not thrown: a thrown error reaches the model wrapped in harness tags.
          if (error instanceof ToolError) return { output: text(error.message), isError: true };
          state.failure ??= error instanceof Error ? error : new Error(String(error));
          throw error;
        }
      },
    }),
  );
  return defineExtension({
    name: "fixer",
    tools,
    tasks: [EndRun],
    sections: [section("system", () => input.system, { tag: false })],
    hooks: [
      hook(GenerationTask, {
        afterResponse: (message: AssistantMessage) => {
          const refused = message.rawStopReason === "refusal";
          if (message.stopReason === "aborted" || (message.stopReason === "error" && !refused)) {
            return;
          }
          state.responses++;
          const calls = message.content.flatMap((part) => (part.type === "toolCall" ? [part] : []));
          const { input: inputTokens, cacheRead, output } = message.usage;
          input.onTurn?.(state.responses, {
            stopReason: message.rawStopReason ?? message.stopReason,
            tools: calls.map((call) => call.name),
            usage: { input: inputTokens, cacheRead, output },
          });
          if (refused) state.failure ??= new AgentFailed("The model declined the task");
          if (message.stopReason === "length") {
            state.failure ??= new AgentFailed("The model reply hit max_tokens before finishing");
          }
          state.round = { calls: new Set(calls.map((call) => call.id)) };
        },
        onYield: () => {
          if (state.result !== undefined || state.failure !== undefined) return undefined;
          if (state.responses >= input.maxTurns) {
            state.failure = gaveUp();
            return undefined;
          }
          return { kind: "continue", continue: NUDGE };
        },
        afterTools: () => {
          if (state.result === undefined && state.failure === undefined) {
            if (state.responses < input.maxTurns) return undefined;
            state.failure = gaveUp();
          }
          return { tasks: [hookTask(EndRun, null)] };
        },
      }),
      hook(ToolTask, {
        beforeTool: (call) =>
          state.round.calls.has(call.id) && state.round.skip !== undefined
            ? { block: state.round.skip }
            : undefined,
        afterTool: (call, result) => {
          // Arguments are checked before beforeTool can block a call, so a skipped call may also
          // come back unavailable or invalid.
          const skipped = hasCode(result, "blocked", "invalid_arguments", "tool_unavailable");
          if (skipped && state.round.skip !== undefined && state.round.calls.has(call.id)) {
            // Without the diagnostic, the model gets the reason alone, not a harness-tagged block.
            return { ...result, output: text(state.round.skip), isError: true, diagnostics: [] };
          }
          // An aborted call gets a second result from the Harness; it is logged once.
          if (!hasCode(result, "aborted", "abandoned")) {
            input.onTool?.(call.name, { ok: result.isError !== true, text: resultText(result) });
          }
          // Later calls in the same turn were planned assuming this one worked.
          if (result.isError === true && state.round.calls.has(call.id))
            state.round.skip ??= SKIPPED;
          return undefined;
        },
      }),
    ],
  });
}

export async function runAgent(input: RunAgentInput): Promise<AgentResult> {
  const session = new Session(
    input.workspace,
    input.rules,
    input.signal,
    input.ready ?? Promise.resolve(),
  );
  const state: RunState = { responses: 0, round: { calls: new Set() } };
  const extensions = [
    fixerExtension(input, session, state),
    ...(input.model.extension ? [input.model.extension] : []),
  ];
  const registry = createRegistry();
  for (const extension of extensions) registry.install(extension);
  const context = BACKGROUND_CONTEXT;
  // A Harness per run: conversations cannot be deleted, so a shared one would grow with every run.
  const harness = await Harness.open(
    new MemoryStorage(),
    {
      models: input.model.models,
      registry,
      identity: { attribution: null },
      settings: {
        retry: { maxRetries: 2 },
        compaction: { enabled: false },
        toolExecution: "sequential",
      },
    },
    context,
  );
  try {
    if (input.signal.aborted) throw abortError(input.signal);
    const conversation = await harness.createConversation(
      { ownership: { kind: "ownerless" }, agent: { model: input.model.ref, extensions } },
      context,
    );
    const onAbort = () => void conversation.abort(context);
    input.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const submission = await conversation.submit(
        { type: "input", content: input.firstMessage },
        context,
      );
      const settled = await submission.wait(context);
      if (input.signal.aborted) {
        await conversation.abort(context);
        throw abortError(input.signal);
      }
      if (state.result) return state.result;
      if (state.failure) throw state.failure;
      const detail = "detail" in settled ? settled.detail : undefined;
      throw new Error(
        typeof detail === "string"
          ? detail
          : `The agent run ended without a fix (${settled.status})`,
      );
    } finally {
      input.signal.removeEventListener("abort", onAbort);
    }
  } finally {
    await harness.close(context);
  }
}

export function abortError(signal: AbortSignal): AgentFailed {
  const reason: unknown = signal.reason;
  if (reason instanceof AgentFailed) return reason;
  return new AgentFailed(reason instanceof Error ? reason.message : "Agent run was aborted");
}
