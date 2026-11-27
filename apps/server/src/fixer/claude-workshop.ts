import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import {
  type AlertFacts,
  type CommitRef,
  FIX_MAX_CHARS,
  fitToGlass,
  type Incident,
  type ProgressStep,
  type Proposal,
  type TestRun as ProposalTests,
  type PullRequest,
  TEST_COMMAND_MAX_CHARS,
} from "@oncall-hud/protocol";
import type { OpenedPullRequest } from "../github";
import type { Diagnosed, WorkContext, Workshop } from "../workshop";
import { AgentFailed, abortError, type Model, type ModelReply, runAgent } from "./agent";
import { pullRequestDetail } from "./pr-detail";
import {
  DIAGNOSE_SYSTEM_PROMPT,
  diagnoseMessage,
  TWEAK_SYSTEM_PROMPT,
  tweakMessage,
} from "./prompt";
import { crashFrame, repoContext, repoPath } from "./repo-context";
import { describePolicy, type RepoPolicy } from "./repo-policy";
import { checkSuspect } from "./suspect";
import type { TestRun } from "./test-report";
import { isTestFile, listPaths, PathRejected, Workspace, type WorkspaceOptions } from "./workspace";

export const PROGRESS_LABEL_MAX = 54;

/** Commits of history each checkout fetches: what blame, a revert and a merge can reach. */
export const HISTORY_DEPTH = 50;

export interface PullRequestOpener {
  openDraftPullRequest(input: {
    branch: string;
    title: string;
    body: string;
    base?: string;
  }): Promise<OpenedPullRequest>;
}

export interface ClaudeWorkshopOptions {
  model: Model;
  pullRequests: PullRequestOpener;
  remoteUrl: string;
  workspace: WorkspaceOptions;
  baseBranch?: string;
  maxTurns: number;
  /** Wall-clock limit of one agent run (diagnose, revise), installs and test runs included. */
  budgetMs: number;
  /** Suffix that keeps branch names unique; random by default. */
  branchSuffix?: () => string;
  log?: (message: string) => void;
}

const BOT = { name: "OnCall HUD Agent", email: "oncall-hud-agent@users.noreply.github.com" };

function step(id: string, label: string, status: ProgressStep["status"]): ProgressStep {
  return { id, label: fitToGlass(label, PROGRESS_LABEL_MAX), status };
}

function testCommand(policy: RepoPolicy): string {
  return fitToGlass(policy.test.command.join(" "), TEST_COMMAND_MAX_CHARS);
}

function proposalTests(run: TestRun, policy: RepoPolicy): ProposalTests {
  const command = testCommand(policy);
  return run.counted
    ? { kind: "counted", command, passed: run.passed, total: run.total }
    : { kind: "uncounted", command };
}

function testsLabel(tests: ProposalTests): string {
  return tests.kind === "counted"
    ? `tests ${tests.passed}/${tests.total} ✓`
    : "tests pass ✓ (not counted)";
}

function testsLine(tests: ProposalTests, by: string): string {
  const command = `\`${tests.command}\``;
  return tests.kind === "counted"
    ? `**Tests:** ${tests.passed}/${tests.total} passed (${command}, ${by})`
    : `**Tests:** passed (${command}, ${by}; its output gives no test count)`;
}

/** One line for the lens on why a mechanical change's test run did not pass. */
function testFailure(run: TestRun, policy: RepoPolicy, where: string): string {
  const command = fitToGlass(policy.test.command.join(" "), 40);
  if (run.timedOut) return `${command} timed out ${where}`;
  if (!run.counted) return `${command} failed ${where}`;
  if (run.total === 0) return `${command} ran no tests ${where}`;
  return `Tests fail ${where}: ${run.passed}/${run.total} passed`;
}

/** Rejects as soon as the signal aborts, for a step that may not watch it. */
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

/** One call's resources: its signal, and the checkouts it holds until it keeps or drops them. */
interface Operation {
  signal: AbortSignal;
  beforePush: WorkContext["beforePush"];
  hold(ws: Workspace): Workspace;
  /** Keeps `ws` for the incident's next call on `branch` instead of removing it at the end. */
  keep(ws: Workspace, branch: string): void;
}

export class ClaudeWorkshop implements Workshop {
  /** Checkouts at a pushed PR head, by incident and then branch, for the next call to reuse. */
  private readonly kept = new Map<string, Map<string, Workspace>>();
  /** Checkouts a running call holds, so a shutdown can remove them too. */
  private readonly held = new Set<Workspace>();
  private readonly running = new Set<AbortController>();
  /** Incidents that closed: a call still finishing for one keeps nothing. */
  private readonly released = new Set<string>();

  constructor(private readonly options: ClaudeWorkshopOptions) {}

  private get base(): string {
    return this.options.baseBranch ?? "main";
  }

  async diagnose(
    input: { incident: Incident; alert: AlertFacts },
    context: WorkContext,
  ): Promise<Diagnosed> {
    const { incident, alert } = input;
    return this.operate(incident.incidentId, context, this.options.budgetMs, async (op) => {
      context.onStep(step("trace", "Pulling stack trace", "running"));
      const frame = crashFrame(alert);
      const ws = op.hold(await this.clone(this.base, op.signal));
      const testedOn = await this.mainFor(ws, incident);
      await ws.git(["checkout", "-q", "--detach", testedOn]);
      // Install and count the suite while the first model turn runs.
      const preparing = (async () => {
        await ws.install(op.signal);
        const baseline = await ws.runTests(op.signal);
        this.options.log?.(`baseline suite: ${baseline.passed}/${baseline.total}`);
        return baseline.total;
      })();
      const ready = preparing.then(() => undefined);
      // Awaited later by the agent loop; until then a failure must not count as unhandled.
      preparing.catch(() => {});
      ready.catch(() => {});
      context.onStep(
        step(
          "trace",
          frame
            ? `Pulled stack trace (${basename(frame.file)}:${frame.line})`
            : "No stack trace; using the error title",
          "done",
        ),
      );

      context.onStep(step("fix", "Claude drafting fix & running tests...", "running"));
      const repo = await repoContext(ws, alert, frame, testedOn);
      const crash =
        frame && repo.crashPath ? { path: repo.crashPath, line: frame.line } : undefined;
      const result = await within(
        op.signal,
        runAgent({
          model: this.options.model,
          workspace: ws,
          system: DIAGNOSE_SYSTEM_PROMPT,
          firstMessage: diagnoseMessage({
            alert,
            crash,
            repoPathOf: (f) => repoPath(f.file, repo.files),
            context: repo,
            runbook: incident.runbook,
            rules: describePolicy(ws.policy),
          }),
          rules: { baseRef: testedOn, testsBefore: preparing, requireAddedTest: true },
          ready,
          askSuspect: true,
          maxTurns: this.options.maxTurns,
          signal: op.signal,
          onTurn: (turn, reply) => this.logTurn("agent", turn, reply),
          onTool: (name, outcome) => this.logTool(name, outcome),
        }),
      );
      const { submission } = result;
      const suspect = await this.suspect(ws, testedOn, submission.suspectCommit);
      if (suspect) {
        context.onStep(
          step("suspect", `Suspect commit ${suspect.sha.slice(0, 7)} · revert offered`, "done"),
        );
      }

      const tests = proposalTests(result.tests, ws.policy);
      const branch = `oncall/fix-${alert.issueId}-${this.suffix()}`;
      // The commit holds exactly the tree the last run_tests passed on; accept merges only it.
      const headSha = await ws.commit({
        message: `${submission.prTitle}\n\n${submission.prSummary}\n\nSentry: ${alert.issueUrl}`,
        author: BOT,
        signal: op.signal,
      });
      const detail = pullRequestDetail(submission.prTitle, await this.committedDiff(ws, testedOn));
      const opened = await this.publish(ws, op, {
        branch,
        title: submission.prTitle,
        body: [
          `**Sentry issue:** ${alert.issueUrl}`,
          `**Error:** \`${alert.title}\``,
          "",
          `**Root cause:** ${submission.rootCauseOneLiner}`,
          `**Fix:** ${submission.proposedFixOneLiner}`,
          "",
          submission.prSummary,
          "",
          testsLine(tests, "run by the agent after its last edit"),
          ...(incident.runbook ? [`**Runbook:** ${incident.runbook.title}`] : []),
          ...(suspect
            ? [
                `**Suspect commit:** ${suspect.sha.slice(0, 7)} ${suspect.subject} (a revert of it is offered beside this fix)`,
              ]
            : []),
          "",
          "---",
          "Produced by the OnCall HUD agent. This is a draft: it needs human approval before it can merge.",
        ].join("\n"),
      });
      op.keep(ws, opened.branch);
      context.onStep(step("fix", `Draft PR #${opened.number} · ${testsLabel(tests)}`, "done"));
      this.options.log?.(`agent finished in ${result.turns} turns; PR ${opened.url}`);
      return {
        rootCause: submission.rootCauseOneLiner,
        fix: {
          summary: submission.proposedFixOneLiner,
          pullRequest: {
            number: opened.number,
            url: opened.url,
            branch: opened.branch,
            status: "DRAFT",
            headSha,
            detail,
          },
          tests,
          testedOn,
        },
        ...(suspect ? { suspectCommit: suspect } : {}),
      };
    });
  }

  async revise(
    input: { incident: Incident; instruction: string },
    context: WorkContext,
  ): Promise<Proposal> {
    const { incident, instruction } = input;
    const fix = incident.stage.phase === "ready" ? incident.stage.fix : undefined;
    if (!fix) throw new Error(`${incident.incidentId} has no fix to revise`);
    const previous = fix.proposal;
    const pr = previous.pullRequest;
    return this.operate(incident.incidentId, context, this.options.budgetMs, async (op) => {
      context.onStep(step("fix", "Claude revising the fix...", "running"));
      const { ws, fresh } = await this.checkout(op, incident.incidentId, pr);
      const testedOn = await this.mainFor(ws, incident);
      // Brought up to main first, so the revision is tested on the main the incident knows.
      const { conflicts } = (await ws.isAncestor(testedOn, "HEAD"))
        ? { conflicts: [] }
        : await ws.merge(testedOn, BOT, op.signal);
      const locked = conflicts.filter((path) => !this.editable(ws, path));
      if (locked.length > 0) {
        throw new Error(
          `Main conflicts with the fix in ${listPaths(locked)}, which the agent may not edit`,
        );
      }
      if (fresh || (await ws.revParse("HEAD")) !== pr.headSha || conflicts.length > 0) {
        await ws.install(op.signal);
      }
      const files = await ws.listFiles();
      const changed = await ws.changedFiles(testedOn);
      const shownFiles = await Promise.all(
        [...new Set([...conflicts, ...changed])]
          .filter((path) => files.includes(path))
          .slice(0, 4)
          .map(async (path) => ({ path, content: await ws.readFile(path) })),
      );
      const result = await within(
        op.signal,
        runAgent({
          model: this.options.model,
          workspace: ws,
          system: TWEAK_SYSTEM_PROMPT,
          firstMessage: tweakMessage({
            instruction,
            rootCause: incident.stage.phase === "ready" ? incident.stage.rootCause : "",
            fix: previous.summary,
            diff: await ws.diff(testedOn),
            shownFiles,
            testFiles: files.filter(isTestFile),
            rules: describePolicy(ws.policy),
            conflicts,
          }),
          rules: {
            baseRef: testedOn,
            testsBefore: previous.tests.kind === "counted" ? previous.tests.total : 0,
            requireAddedTest: false,
            conflicted: conflicts,
          },
          maxTurns: this.options.maxTurns,
          signal: op.signal,
          onTurn: (turn, reply) => this.logTurn("revise", turn, reply),
          onTool: (name, outcome) => this.logTool(name, outcome),
        }),
      );
      const headSha = await ws.commit({
        message: `${result.submission.prTitle}\n\nRequested on glass: "${instruction}"\n\n${result.submission.prSummary}`,
        author: BOT,
        signal: op.signal,
      });
      // A revision pushes to the open PR, whose title on GitHub stays what the first run chose.
      const detail = pullRequestDetail(
        pr.detail?.title ?? result.submission.prTitle,
        await this.committedDiff(ws, testedOn),
      );
      const tests = proposalTests(result.tests, ws.policy);
      const revised: Proposal = {
        ...previous,
        summary: result.submission.proposedFixOneLiner,
        pullRequest: { ...pr, status: "DRAFT", headSha, detail },
        tests,
        testedOn,
      };
      op.beforePush({ branch: pr.branch, headSha, proposal: revised });
      await ws.push(pr.branch, { replacing: pr.headSha, signal: op.signal });
      op.keep(ws, pr.branch);
      context.onStep(step("fix", `Updated PR #${pr.number} · ${testsLabel(tests)}`, "done"));
      return revised;
    });
  }

  async prepare(
    input: { incident: Incident; proposal: "revert" | "rollback"; revertOf: CommitRef["sha"] },
    context: WorkContext,
  ): Promise<Proposal> {
    const { incident, proposal: kind, revertOf } = input;
    const short = revertOf.slice(0, 7);
    return this.operate(incident.incidentId, context, undefined, async (op) => {
      const ws = op.hold(await this.clone(this.base, op.signal));
      const testedOn = await this.mainFor(ws, incident);
      await ws.git(["checkout", "-q", "--detach", testedOn]);
      if (!(await ws.isAncestor(revertOf, testedOn))) {
        throw new Error(`Commit ${short} is not in the last ${HISTORY_DEPTH} commits of main`);
      }
      const subject = (await ws.git(["log", "-1", "--format=%s", revertOf])).trim();
      await ws.revert(revertOf, BOT, op.signal);
      const problems = await ws.changeProblems(testedOn);
      if (problems[0]) throw new Error(`Revert refused: ${problems[0]}`);
      await ws.install(op.signal);
      const run = await ws.runTests(op.signal);
      if (!run.ok) throw new Error(testFailure(run, ws.policy, "with the revert"));
      const tests = proposalTests(run, ws.policy);
      const title = (await ws.git(["log", "-1", "--format=%s"])).trim();
      const headSha = await ws.revParse("HEAD");
      const detail = pullRequestDetail(title, await this.committedDiff(ws, testedOn));
      const merged = incident.stage.phase === "regressed" ? incident.stage.merged : undefined;
      const why =
        kind === "rollback"
          ? `Rolls back ${short}${merged ? `, the merge of PR #${merged.proposal.pullRequest.number}` : ""}, because errors continued after it.`
          : `Reverts ${short} (${subject}), which the agent named as the commit that introduced the error.`;
      const opened = await this.publish(ws, op, {
        branch: `oncall/${kind}-${short}-${this.suffix()}`,
        title,
        body: [
          `**Incident:** ${incident.incidentId} · ${incident.issues[0]?.url ?? ""}`,
          "",
          why,
          "",
          testsLine(tests, "run by the server on the revert"),
          "",
          "---",
          "Prepared by the OnCall HUD server with `git revert`, without a model. This is a draft: it needs human approval before it can merge.",
        ].join("\n"),
      });
      op.keep(ws, opened.branch);
      this.options.log?.(`${kind} of ${short} ready; PR ${opened.url}`);
      return {
        summary: fitToGlass(
          kind === "rollback" && merged
            ? `Revert of PR #${merged.proposal.pullRequest.number} on main`
            : `Revert ${short} ${subject}`,
          FIX_MAX_CHARS,
        ),
        pullRequest: {
          number: opened.number,
          url: opened.url,
          branch: opened.branch,
          status: "DRAFT",
          headSha,
          detail,
        },
        tests,
        testedOn,
      };
    });
  }

  async retest(
    input: { incident: Incident; proposal: Proposal },
    context: WorkContext,
  ): Promise<Proposal> {
    const { incident, proposal } = input;
    const pr = proposal.pullRequest;
    return this.operate(incident.incidentId, context, undefined, async (op) => {
      const { ws } = await this.checkout(op, incident.incidentId, pr);
      const testedOn = await this.mainFor(ws, incident);
      if (!(await ws.isAncestor(testedOn, "HEAD"))) {
        const { conflicts } = await ws.merge(testedOn, BOT, op.signal);
        if (conflicts.length > 0) {
          throw new Error(`Main conflicts with PR #${pr.number} in ${listPaths(conflicts)}`);
        }
      }
      const problems = await ws.changeProblems(testedOn);
      if (problems[0]) throw new Error(`PR #${pr.number} breaks a rule of main: ${problems[0]}`);
      await ws.install(op.signal);
      const run = await ws.runTests(op.signal);
      if (!run.ok) {
        throw new Error(testFailure(run, ws.policy, `on main ${testedOn.slice(0, 7)}`));
      }
      const headSha = await ws.revParse("HEAD");
      const detail = pullRequestDetail(
        pr.detail?.title ?? proposal.summary,
        await this.committedDiff(ws, testedOn),
      );
      const retested: Proposal = {
        ...proposal,
        pullRequest: { ...pr, headSha, detail },
        tests: proposalTests(run, ws.policy),
        testedOn,
      };
      if (headSha !== pr.headSha) {
        op.beforePush({ branch: pr.branch, headSha, proposal: retested });
        await ws.push(pr.branch, { replacing: pr.headSha, signal: op.signal });
      }
      op.keep(ws, pr.branch);
      this.options.log?.(`re-tested PR #${pr.number} on main ${testedOn.slice(0, 7)}`);
      return retested;
    });
  }

  async release(incidentId: string): Promise<void> {
    this.released.add(incidentId);
    const kept = [...(this.kept.get(incidentId)?.values() ?? [])];
    this.kept.delete(incidentId);
    await Promise.all(kept.map((ws) => ws.remove()));
  }

  async releaseAll(): Promise<void> {
    for (const controller of this.running) {
      controller.abort(new AgentFailed("The server is shutting down"));
    }
    const all = [
      ...[...this.kept.values()].flatMap((byBranch) => [...byBranch.values()]),
      ...this.held,
    ];
    this.kept.clear();
    this.held.clear();
    await Promise.all(all.map((ws) => ws.remove()));
  }

  /**
   * Runs one call: links its signal to the caller's, a shutdown and the budget, and at the end
   * stops what it started and removes every checkout it held and did not keep.
   */
  private async operate<T>(
    incidentId: string,
    context: WorkContext,
    budgetMs: number | undefined,
    body: (op: Operation) => Promise<T>,
  ): Promise<T> {
    const stop = new AbortController();
    const signals = [context.signal, stop.signal];
    let timer: NodeJS.Timeout | undefined;
    if (budgetMs !== undefined) {
      const budget = new AbortController();
      timer = setTimeout(
        () => budget.abort(new AgentFailed(`Agent ran out of its ${budgetMs / 1000}s budget`)),
        budgetMs,
      );
      signals.push(budget.signal);
    }
    const signal = AbortSignal.any(signals);
    const held = new Set<Workspace>();
    const kept = new Set<Workspace>();
    this.running.add(stop);
    const op: Operation = {
      signal,
      beforePush: context.beforePush,
      hold: (ws) => {
        held.add(ws);
        this.held.add(ws);
        return ws;
      },
      keep: (ws, branch) => {
        if (this.released.has(incidentId)) return;
        const byBranch = this.kept.get(incidentId) ?? new Map<string, Workspace>();
        const replaced = byBranch.get(branch);
        if (replaced && replaced !== ws) held.add(replaced);
        byBranch.set(branch, ws);
        this.kept.set(incidentId, byBranch);
        kept.add(ws);
      },
    };
    try {
      return await body(op);
    } catch (error) {
      throw signal.aborted ? abortError(signal) : error;
    } finally {
      clearTimeout(timer);
      this.running.delete(stop);
      // Kills what is still running for this call, such as an install started beside the agent.
      stop.abort(new AgentFailed("The call ended"));
      await Promise.all(
        [...held].map(async (ws) => {
          this.held.delete(ws);
          if (!kept.has(ws)) await ws.remove();
        }),
      );
    }
  }

  private clone(branch: string, signal: AbortSignal): Promise<Workspace> {
    return Workspace.clone({
      remoteUrl: this.options.remoteUrl,
      branch,
      base: this.base,
      options: this.options.workspace,
      depth: HISTORY_DEPTH,
      signal,
    });
  }

  /** A checkout of the PR at the head the server pushed: the one kept from before, or a new one. */
  private async checkout(
    op: Operation,
    incidentId: string,
    pr: PullRequest,
  ): Promise<{ ws: Workspace; fresh: boolean }> {
    // `fresh`: its dependencies are not installed, or may have been removed.
    const byBranch = this.kept.get(incidentId);
    const kept = byBranch?.get(pr.branch);
    byBranch?.delete(pr.branch);
    if (kept) {
      op.hold(kept);
      if ((await kept.revParse("HEAD")) === pr.headSha) {
        const cleaned = await kept.clean();
        await kept.refreshBase(op.signal);
        return { ws: kept, fresh: cleaned };
      }
    }
    const ws = op.hold(await this.clone(pr.branch, op.signal));
    if ((await ws.revParse("HEAD")) !== pr.headSha) {
      throw new Error(`PR #${pr.number} changed on GitHub since the server pushed it`);
    }
    return { ws, fresh: true };
  }

  /**
   * The main commit to work on: the one the incident last heard of, so a result is never tested
   * on a main the incident does not know; the remote's main when the incident names none.
   */
  private async mainFor(ws: Workspace, incident: Incident): Promise<string> {
    const tip = await ws.baseTip();
    const wanted = incident.main?.sha;
    if (!wanted || wanted === tip) return tip;
    if (await ws.isAncestor(wanted, tip)) return wanted;
    throw new Error(
      `Main ${wanted.slice(0, 7)} is not in the last ${HISTORY_DEPTH} commits of ${this.base}`,
    );
  }

  /** Pushes a new branch and opens its Draft PR; deletes the branch again if that fails. */
  private async publish(
    ws: Workspace,
    op: Operation,
    input: { branch: string; title: string; body: string },
  ): Promise<OpenedPullRequest> {
    const head = await ws.revParse("HEAD");
    op.beforePush({ branch: input.branch, headSha: head });
    await ws.push(input.branch, { signal: op.signal });
    this.options.log?.(`pushed ${input.branch}`);
    try {
      return await within(
        op.signal,
        this.options.pullRequests.openDraftPullRequest({ ...input, base: this.base }),
      );
    } catch (error) {
      await ws.undoPush(input.branch, head, undefined);
      throw error;
    }
  }

  private async suspect(
    ws: Workspace,
    base: string,
    named: string | undefined,
  ): Promise<CommitRef | undefined> {
    if (!named) return undefined;
    const checked = await checkSuspect(ws, base, named);
    if ("dropped" in checked) {
      this.options.log?.(`suspect commit dropped: ${checked.dropped}`);
      return undefined;
    }
    return checked;
  }

  private editable(ws: Workspace, path: string): boolean {
    try {
      ws.refuseProtected(path);
      return true;
    } catch (error) {
      if (error instanceof PathRejected) return false;
      throw error;
    }
  }

  /** The committed change from `base`, leaving out files the test run wrote. */
  private committedDiff(ws: Workspace, base: string): Promise<string> {
    return ws.git(["diff", base, "HEAD"]);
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
}
