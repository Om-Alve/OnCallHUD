import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { type Diagnosis, fitToGlass, type Incident, type ProgressStep } from "@oncall-hud/protocol";
import type { OpenedPullRequest } from "../github";
import type { Alert, Fixer, OnProgress, RunbookMatch, Runbooks, StackFrame } from "../ports";
import {
  AgentFailed,
  type AgentResult,
  abortError,
  type Model,
  type ModelReply,
  runAgent,
} from "./agent";
import { pullRequestDetail } from "./pr-detail";
import {
  diagnoseMessage,
  type RepoContext,
  SYSTEM_PROMPT,
  TWEAK_SYSTEM_PROMPT,
  tweakMessage,
} from "./prompt";
import { describePolicy, type RepoPolicy } from "./repo-policy";
import type { TestRun } from "./test-report";
import { isTestFile, Workspace, type WorkspaceOptions } from "./workspace";

export const PROGRESS_LABEL_MAX = 54;

export interface PullRequestOpener {
  openDraftPullRequest(input: {
    branch: string;
    title: string;
    body: string;
    base?: string;
  }): Promise<OpenedPullRequest>;
}

export interface ClaudeFixerOptions {
  model: Model;
  runbooks: Runbooks;
  pullRequests: PullRequestOpener;
  remoteUrl: string;
  workspace: WorkspaceOptions;
  baseBranch?: string;
  maxTurns: number;
  budgetMs: number;
  /** Suffix that keeps branch names unique; random by default. */
  branchSuffix?: () => string;
  log?: (message: string) => void;
}

type WithDiagnosis = Extract<Incident, { diagnosis: Diagnosis }>;

const BOT = { name: "OnCall HUD Agent", email: "oncall-hud-agent@users.noreply.github.com" };

function step(id: string, label: string, status: ProgressStep["status"]): ProgressStep {
  return { id, label: fitToGlass(label, PROGRESS_LABEL_MAX), status };
}

/** The innermost frame in app code, or the innermost frame when none is marked in-app. */
export function crashFrame(alert: Alert): StackFrame | undefined {
  return alert.stack?.find((frame) => frame.inApp) ?? alert.stack?.[0];
}

/** Maps a frame's file, often an absolute path on the crashing host, to a repo path by longest suffix. */
export function repoPath(file: string, repoFiles: string[]): string | undefined {
  const normalized = file.replace(/\\/g, "/").replace(/^file:\/\//, "");
  let best: string | undefined;
  for (const candidate of repoFiles) {
    if (normalized === candidate || normalized.endsWith(`/${candidate}`)) {
      if (!best || candidate.length > best.length) best = candidate;
    }
  }
  return best;
}

function coveringTest(sourcePath: string, testFiles: string[], contents: Map<string, string>) {
  const stem = basename(sourcePath).replace(/\.[^.]+$/, "");
  const byName = testFiles.find((path) => basename(path).startsWith(`${stem}.`));
  if (byName) return byName;
  return testFiles.find((path) => contents.get(path)?.includes(`/${stem}`));
}

function testsLabel(tests: TestRun): string {
  return tests.counted ? `tests ${tests.passed}/${tests.total} ✓` : "tests pass ✓ (not counted)";
}

function prBody(input: {
  alert: Alert;
  submission: AgentResult["submission"];
  tests: TestRun;
  policy: RepoPolicy;
  runbook: RunbookMatch | undefined;
}): string {
  const { alert, submission, tests, policy, runbook } = input;
  const command = `\`${policy.test.command.join(" ")}\``;
  return [
    `**Sentry issue:** ${alert.issueUrl}`,
    `**Error:** \`${alert.title}\``,
    "",
    `**Root cause:** ${submission.rootCauseOneLiner}`,
    `**Fix:** ${submission.proposedFixOneLiner}`,
    "",
    submission.prSummary,
    "",
    tests.counted
      ? `**Tests:** ${tests.passed}/${tests.total} passed (${command}, run by the agent after its last edit)`
      : `**Tests:** passed (${command}, run by the agent after its last edit; its output gives no test count)`,
    ...(runbook ? [`**Runbook:** ${runbook.title}`] : []),
    "",
    "---",
    "Produced by the OnCall HUD agent. This is a draft: it needs human approval before it can merge.",
  ].join("\n");
}

interface Budget {
  signal: AbortSignal;
  done: () => void;
}

function budget(ms: number): Budget {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new AgentFailed(`Agent ran out of its ${ms / 1000}s budget`)),
    ms,
  );
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

/** Rejects as soon as the budget runs out, even while a step ignores the signal. */
function within<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export class ClaudeFixer implements Fixer {
  /** Workspaces by PR number, kept so a tweak can reuse the checkout and installed modules. */
  private readonly workspaces = new Map<number, Workspace>();
  /** Checkouts of diagnoses still running, so a shutdown can remove them too. */
  private readonly inFlight = new Set<Workspace>();

  constructor(private readonly options: ClaudeFixerOptions) {}

  private get base(): string {
    return this.options.baseBranch ?? "main";
  }

  async diagnose(alert: Alert, onProgress: OnProgress): Promise<Diagnosis> {
    // One incident at a time: a new alert means earlier checkouts are no longer needed.
    await this.releaseAll();
    const limit = budget(this.options.budgetMs);
    let workspace: Workspace | undefined;
    let cloning: Promise<Workspace> | undefined;
    let kept = false;
    try {
      onProgress(step("trace", "Pulling stack trace", "running"));
      const frame = crashFrame(alert);
      cloning = Workspace.clone({
        remoteUrl: this.options.remoteUrl,
        branch: this.base,
        base: this.base,
        options: this.options.workspace,
        signal: limit.signal,
      }).then((ws) => {
        this.inFlight.add(ws);
        return ws;
      });
      // Install and count the suite while the runbook search and the first model turn run.
      const preparing = cloning.then(async (ws) => {
        this.options.log?.("workspace cloned");
        await ws.install(limit.signal);
        this.options.log?.("dependencies installed");
        const baseline = await ws.runTests(limit.signal);
        this.options.log?.(`baseline suite: ${baseline.passed}/${baseline.total}`);
        return baseline.total;
      });
      const ready = preparing.then(() => undefined);
      // Awaited later by the agent loop; until then a failure must not count as unhandled.
      preparing.catch(() => {});
      ready.catch(() => {});
      onProgress(
        step(
          "trace",
          frame
            ? `Pulled stack trace (${basename(frame.file)}:${frame.line})`
            : "No stack trace; using the error title",
          "done",
        ),
      );

      onProgress(step("runbook", "Searching runbooks", "running"));
      const runbook = await within(
        limit.signal,
        this.options.runbooks
          .search(`${alert.title} ${alert.culprit}`.trim())
          .then((matches) => matches[0])
          .catch((error: unknown) => {
            this.options.log?.(`Runbook search failed: ${String(error)}`);
            return undefined;
          }),
      );
      onProgress(
        step(
          "runbook",
          runbook ? `Matched runbook (${runbook.title})` : "No runbook matched",
          "done",
        ),
      );

      onProgress(step("fix", "Claude drafting fix & running tests...", "running"));
      workspace = await within(limit.signal, cloning);
      const ws = workspace;
      const context = await this.repoContext(ws, alert, frame);
      const crash =
        frame && context.crashPath ? { path: context.crashPath, line: frame.line } : undefined;
      const result = await within(
        limit.signal,
        runAgent({
          model: this.options.model,
          workspace: ws,
          system: SYSTEM_PROMPT,
          firstMessage: diagnoseMessage({
            alert,
            crash,
            repoPathOf: (f) => repoPath(f.file, context.files),
            context,
            runbook,
            rules: describePolicy(ws.policy),
          }),
          rules: { baseRef: "HEAD", testsBefore: preparing, requireAddedTest: true },
          ready,
          maxTurns: this.options.maxTurns,
          signal: limit.signal,
          onTurn: (turn, reply) => this.logTurn("agent", turn, reply),
          onTool: (name, result) => this.logTool(name, result),
        }),
      );
      const branch = `oncall/fix-${alert.issueId}-${this.suffix()}`;
      // The commit holds exactly the tree the last run_tests passed on; accept merges only it.
      const headSha = await ws.commitAndPush({
        branch,
        message: `${result.submission.prTitle}\n\n${result.submission.prSummary}\n\nSentry: ${alert.issueUrl}`,
        author: BOT,
        signal: limit.signal,
      });
      this.options.log?.(`pushed ${branch}`);
      const opened = await within(
        limit.signal,
        this.options.pullRequests.openDraftPullRequest({
          branch,
          base: this.base,
          title: result.submission.prTitle,
          body: prBody({
            alert,
            submission: result.submission,
            tests: result.tests,
            policy: ws.policy,
            runbook,
          }),
        }),
      );
      const detail = pullRequestDetail(
        result.submission.prTitle,
        await ws.diff(`origin/${this.base}`),
      );
      this.workspaces.set(opened.number, ws);
      this.inFlight.delete(ws);
      kept = true;
      onProgress(step("fix", `Draft PR #${opened.number} · ${testsLabel(result.tests)}`, "done"));
      this.options.log?.(`agent finished in ${result.turns} turns; PR ${opened.url}`);
      return {
        rootCauseOneLiner: result.submission.rootCauseOneLiner,
        proposedFixOneLiner: result.submission.proposedFixOneLiner,
        pullRequest: {
          number: opened.number,
          url: opened.url,
          branch: opened.branch,
          testsPassed: result.tests.passed,
          testsTotal: result.tests.total,
          status: "DRAFT",
          headSha,
          detail,
        },
        ...(runbook ? { matchedRunbook: { ...runbook, checkedSteps: [] } } : {}),
      };
    } catch (error) {
      throw limit.signal.aborted ? abortError(limit.signal) : error;
    } finally {
      limit.done();
      if (!kept && cloning) {
        // A clone that finishes after the failure is removed when it arrives.
        const removal = cloning.then(
          (ws) => {
            this.inFlight.delete(ws);
            return ws.remove();
          },
          () => {},
        );
        if (workspace) await removal;
      }
    }
  }

  async tweak(incident: Incident, instruction: string, onProgress: OnProgress): Promise<Diagnosis> {
    if (!("diagnosis" in incident)) throw new Error(`${incident.incidentId} has no pull request`);
    const { diagnosis } = incident as WithDiagnosis;
    const pr = diagnosis.pullRequest;
    const limit = budget(this.options.budgetMs);
    try {
      onProgress(step("fix", "Claude revising the fix...", "running"));
      let ws = this.workspaces.get(pr.number);
      if (!ws) {
        ws = await within(
          limit.signal,
          Workspace.clone({
            remoteUrl: this.options.remoteUrl,
            branch: pr.branch,
            base: this.base,
            options: this.options.workspace,
            signal: limit.signal,
          }),
        );
        this.workspaces.set(pr.number, ws);
        await within(limit.signal, ws.install(limit.signal));
      }
      const baseRef = `origin/${this.base}`;
      const changed = await ws.changedFiles(baseRef);
      const files = await ws.listFiles();
      const shownFiles = await Promise.all(
        changed
          .filter((path) => files.includes(path))
          .slice(0, 4)
          .map(async (path) => ({ path, content: await ws.readFile(path) })),
      );
      const result = await within(
        limit.signal,
        runAgent({
          model: this.options.model,
          workspace: ws,
          system: TWEAK_SYSTEM_PROMPT,
          firstMessage: tweakMessage({
            instruction,
            rootCause: diagnosis.rootCauseOneLiner,
            fix: diagnosis.proposedFixOneLiner,
            diff: await ws.diff(baseRef),
            shownFiles,
            testFiles: files.filter(isTestFile),
            rules: describePolicy(ws.policy),
          }),
          rules: { baseRef, testsBefore: pr.testsTotal, requireAddedTest: false },
          maxTurns: this.options.maxTurns,
          signal: limit.signal,
          onTurn: (turn, reply) => this.logTurn("tweak", turn, reply),
          onTool: (name, result) => this.logTool(name, result),
        }),
      );
      const headSha = await ws.commitAndPush({
        branch: pr.branch,
        message: `${result.submission.prTitle}\n\nRequested on glass: "${instruction}"\n\n${result.submission.prSummary}`,
        author: BOT,
        signal: limit.signal,
      });
      // A revision pushes to the open PR, whose title on GitHub stays what the first run chose.
      const detail = pullRequestDetail(
        pr.detail?.title ?? result.submission.prTitle,
        await ws.diff(baseRef),
      );
      onProgress(step("fix", `Updated PR #${pr.number} · ${testsLabel(result.tests)}`, "done"));
      return {
        ...diagnosis,
        rootCauseOneLiner: result.submission.rootCauseOneLiner,
        proposedFixOneLiner: result.submission.proposedFixOneLiner,
        pullRequest: {
          ...pr,
          testsPassed: result.tests.passed,
          testsTotal: result.tests.total,
          status: "DRAFT",
          headSha,
          detail,
        },
      };
    } catch (error) {
      // The checkout may hold half-applied edits; the next tweak starts from the pushed branch.
      const ws = this.workspaces.get(pr.number);
      this.workspaces.delete(pr.number);
      await ws?.remove();
      throw limit.signal.aborted ? abortError(limit.signal) : error;
    } finally {
      limit.done();
    }
  }

  async release(incident: Incident): Promise<void> {
    if (!("diagnosis" in incident)) return;
    const number = (incident as WithDiagnosis).diagnosis.pullRequest.number;
    const ws = this.workspaces.get(number);
    this.workspaces.delete(number);
    await ws?.remove();
  }

  async releaseAll(): Promise<void> {
    const all = [...this.workspaces.values(), ...this.inFlight];
    this.workspaces.clear();
    this.inFlight.clear();
    await Promise.all(all.map((ws) => ws.remove()));
  }

  private logTurn(kind: string, turn: number, reply: ModelReply): void {
    const tools = reply.content.flatMap((block) => (block.type === "tool_use" ? [block.name] : []));
    const usage = reply.usage
      ? ` tokens in=${reply.usage.input} cached=${reply.usage.cacheRead} out=${reply.usage.output}`
      : "";
    this.options.log?.(`${kind} turn ${turn}: ${reply.stop_reason} [${tools.join(", ")}]${usage}`);
  }

  private logTool(name: string, result: { ok: boolean; text: string }): void {
    const line = result.text.split("\n")[0] ?? "";
    this.options.log?.(`  ${name} ${result.ok ? "ok" : "error"}: ${line.slice(0, 160)}`);
  }

  private suffix(): string {
    return this.options.branchSuffix?.() ?? randomBytes(3).toString("hex");
  }

  private async repoContext(
    ws: Workspace,
    alert: Alert,
    frame: StackFrame | undefined,
  ): Promise<RepoContext & { crashPath: string | undefined }> {
    const files = await ws.listFiles();
    const crashPath = frame ? repoPath(frame.file, files) : undefined;
    const testFiles = files.filter(isTestFile);
    const stackPaths = [
      ...new Set(
        (alert.stack ?? [])
          .filter((f) => f.inApp)
          .map((f) => repoPath(f.file, files))
          .filter((path): path is string => path !== undefined),
      ),
    ];
    const [gitLog, latestCrashCommitDiff, testContents] = await Promise.all([
      ws.git(["log", "--format=%h %ad %an %s", "--date=short", "-n", "10"]),
      crashPath
        ? ws
            .git(["log", "-1", "--format=%H", "--", crashPath])
            .then((sha) =>
              sha.trim() ? ws.git(["show", "--format=commit %h %s%n%n%b", sha.trim()]) : undefined,
            )
            .catch(() => undefined)
        : Promise.resolve(undefined),
      Promise.all(testFiles.map(async (path) => [path, await ws.readFile(path)] as const)).then(
        (entries) => new Map(entries),
      ),
    ]);
    const test = crashPath ? coveringTest(crashPath, testFiles, testContents) : undefined;
    const shownPaths = [...stackPaths.slice(0, 3), ...(test ? [test] : [])];
    const shownFiles = await Promise.all(
      shownPaths.map(async (path) => ({ path, content: await ws.readFile(path) })),
    );
    return { files, gitLog, latestCrashCommitDiff, shownFiles, testFiles, crashPath };
  }
}
