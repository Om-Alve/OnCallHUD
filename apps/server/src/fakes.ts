import { createHash } from "node:crypto";
import {
  type AlertFacts,
  type CommitRef,
  FIX_MAX_CHARS,
  fitToGlass,
  type Incident,
  type IncidentIn,
  PR_DETAIL_LINE_MAX_CHARS,
  type ProgressStep,
  type Proposal,
  type PullRequest,
  type PullRequestDetail,
} from "@oncall-hud/protocol";
import { type Block, plainText } from "./notion/blocks";
import { postMortemBlocks } from "./notion/post-mortem";
import {
  type ChatChannel,
  type ChatPost,
  HeadMovedError,
  type IncidentLog,
  type MergeResult,
  type Metrics,
  type NeedsHumanReason,
  type Ports,
  type PostMortemDetails,
  type RunbookMatch,
  type Runbooks,
  type SourceControl,
  type Transcriber,
} from "./ports";
import type { Diagnosed, WorkContext, Workshop } from "./workshop";

const FAKE_RUNBOOK: RunbookMatch = {
  title: "Null Cart Guard",
  notionPageId: "fake-runbook-4",
  steps: [
    "Confirm errors started with the last deploy",
    "Guard empty cart and return 400",
    "Watch the error rate return to baseline",
  ],
};

const FAKE_STOCK_RUNBOOK: RunbookMatch = {
  title: "Stock Reservation Errors",
  notionPageId: "fake-runbook-7",
  steps: [
    "Check which request sizes the failing reservations had",
    "Validate quantities at the API edge",
    "Release holds left by failed reservations",
  ],
};

export const FAKE_ROOT_CAUSE = "Null cart.items in v2.14.3";
export const FAKE_FIX_SUMMARY = "Guard empty cart -> return 400";
/** The commit the fake agent blames: the release that added the promotion. */
export const FAKE_SUSPECT: CommitRef = {
  sha: "3f2a1c9b8e7d6c5b4a39281706f5e4d3c2b1a090",
  subject: "Add first-item promotion",
};
export const FAKE_MAIN_SHA = "1111111111111111111111111111111111111111";

export const FAKE_FIX_DETAIL: PullRequestDetail = {
  title: "Guard the empty cart and return 400",
  files: [
    { path: "src/checkout.ts", additions: 3, deletions: 1 },
    { path: "test/checkout.test.ts", additions: 4, deletions: 0 },
  ],
  lines: [
    "src/checkout.ts +3 -1",
    "@@ line 82",
    "   const total = priceCart(cart);",
    "-  const first = cart.items[0].price;",
    "+  if (cart.items.length === 0) {",
    '+    throw new HttpError(400, "Cart is empty");',
    "+  }",
    "test/checkout.test.ts +4 -0",
    "@@ line 40",
    '+it("rejects an empty cart with 400", () => {',
    '+  const cart = { id: "c", items: [] };',
    "+  assert.throws(() => checkout(cart), /Cart is empty/);",
    "+});",
  ],
  omittedLines: 0,
};

/** The service of the fake inventory crash, a problem of its own beside the checkout one. */
export const FAKE_INVENTORY_SERVICE = "inventory-api";
/** The Sentry issue of the fake inventory crash. */
export const FAKE_INVENTORY_ISSUE_ID = "7867364100";

/**
 * What the fake agent finds for one kind of crash: its steps, cause, fix and the commit it blames,
 * and the size of the suite before and after the fix. The revert and the rollback each take the
 * suite back to its size before the fix.
 */
interface FakeStory {
  steps: Omit<ProgressStep, "status">[];
  rootCause: string;
  fix: { summary: string; branch: string; detail: PullRequestDetail };
  suspect: CommitRef;
  tests: { before: number; after: number };
}

const CHECKOUT_STORY: FakeStory = {
  steps: [
    { id: "trace", label: "Pulled stack trace (checkout.ts:84)" },
    { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)" },
    { id: "fix", label: "Claude drafting fix & running test suite..." },
  ],
  rootCause: FAKE_ROOT_CAUSE,
  fix: { summary: FAKE_FIX_SUMMARY, branch: "null-cart-guard", detail: FAKE_FIX_DETAIL },
  suspect: FAKE_SUSPECT,
  tests: { before: 17, after: 18 },
};

const INVENTORY_STORY: FakeStory = {
  steps: [
    { id: "trace", label: "Pulled stack trace (inventory.ts:41)" },
    { id: "history", label: "Read the last commits to inventory.ts" },
    { id: "fix", label: "Claude drafting fix & running test suite..." },
  ],
  rootCause: "Negative qty reaches reserveStock",
  fix: {
    summary: "Reject qty < 1 with 400 before reserving",
    branch: "reject-bad-quantity",
    detail: {
      title: "Reject quantities below 1 before reserving stock",
      files: [
        { path: "src/inventory.ts", additions: 3, deletions: 0 },
        { path: "test/inventory.test.ts", additions: 3, deletions: 0 },
      ],
      lines: [
        "src/inventory.ts +3 -0",
        "@@ line 38",
        " export function reserveStock(sku: string, qty: number): Reservation {",
        "+  if (!Number.isInteger(qty) || qty < 1) {",
        '+    throw new HttpError(400, "Quantity must be at least 1");',
        "+  }",
        "   const holds = new Array(qty).fill(sku);",
        "test/inventory.test.ts +3 -0",
        "@@ line 52",
        '+it("rejects a negative quantity with 400", () => {',
        '+  assert.throws(() => reserveStock("sku-1", -1), /at least 1/);',
        "+});",
      ],
      omittedLines: 0,
    },
  },
  suspect: {
    sha: "8c41d07e5a9b3f26d1e0c7b4a5938f2e1d6c0b79",
    subject: "Let carts edit quantities",
  },
  tests: { before: 23, after: 24 },
};

function storyOf(service: string): FakeStory {
  return service === FAKE_INVENTORY_SERVICE ? INVENTORY_STORY : CHECKOUT_STORY;
}

const counted = (total: number): Proposal["tests"] => ({
  kind: "counted",
  command: "npm test",
  passed: total,
  total,
});

const FAKE_ERROR_SERIES = [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42];
/** Error series of issues whose crash is not the checkout one, by Sentry issue id. */
const FAKE_SERIES_BY_ISSUE: Record<string, number[]> = {
  [FAKE_INVENTORY_ISSUE_ID]: [0, 0, 1, 0, 0, 1, 0, 0, 1, 2, 3, 5, 7, 6, 9],
};

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    });
  });
}

/** A 40-hex sha that is the same for the same seed, so runs are reproducible. */
export function fakeSha(seed: string): string {
  return createHash("sha1").update(seed).digest("hex");
}

/**
 * The fake repository behind the fake workshop and source control: one main branch, PR numbers
 * from 412 up, and commits named by a counter.
 */
export class FakeRepository {
  main = FAKE_MAIN_SHA;
  private commits = 0;
  private pulls = 411;

  constructor(readonly name = "acme/checkout-api") {}

  commit(): string {
    this.commits += 1;
    return fakeSha(`${this.name} commit ${this.commits}`);
  }

  openPullRequest(branch: string, detail?: PullRequestDetail): PullRequest {
    this.pulls += 1;
    return {
      number: this.pulls,
      url: `https://github.com/${this.name}/pull/${this.pulls}`,
      branch,
      status: "DRAFT",
      headSha: this.commit(),
      ...(detail ? { detail } : {}),
    };
  }

  /** Someone pushed to main outside OnCall HUD. */
  pushToMain(): string {
    this.main = this.commit();
    return this.main;
  }
}

type WorkKind = "diagnose" | "revise" | "prepare" | "retest";

/** The diff after a revision: one more added line, after the first one, that quotes the instruction. */
export function tweakedDetail(detail: PullRequestDetail, instruction: string): PullRequestDetail {
  const added = `+    console.warn(${JSON.stringify(instruction)});`;
  const lines = [...detail.lines];
  lines.splice(lines.findIndex((line) => line.startsWith("+")) + 1, 0, added);
  const [first, ...rest] = detail.files;
  const files = first ? [{ ...first, additions: first.additions + 1 }, ...rest] : [];
  if (first) lines[0] = `${first.path} +${first.additions + 1} -${first.deletions}`;
  return {
    ...detail,
    files,
    lines: lines.map((line) => fitToGlass(line, PR_DETAIL_LINE_MAX_CHARS)),
  };
}

/** A fix line that visibly follows the instruction, so fake runs show the tweak on the lens. */
export function tweakedFixLine(instruction: string): string {
  const words = instruction
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/^(?:also|please|and|then)\s+/i, "");
  const line = words.charAt(0).toUpperCase() + words.slice(1);
  return fitToGlass(line || FAKE_FIX_SUMMARY, FIX_MAX_CHARS);
}

export interface FakeWorkshopOptions {
  repository: FakeRepository;
  /** Delay per progress step and per mechanical job. */
  stepMs: number;
  /** Delay of a re-test, when it should differ from stepMs. */
  retestMs?: number;
  /** Whether the agent names the commit it blames, which adds a revert beside the fix. */
  blame?: boolean;
  /** Whether the agent manages a fix; without one, only the revert is offered (if blamed). */
  fix?: boolean;
}

/**
 * A scripted workshop: the agent finds the null cart in checkout-api and a negative quantity in
 * inventory-api, and mechanical jobs succeed on the main the incident names. Tests can hold a kind of job until they release it, or make the next
 * one fail.
 */
export class FakeWorkshop implements Workshop {
  readonly calls: { kind: WorkKind; incidentId: string; detail?: string }[] = [];
  readonly released: string[] = [];
  private readonly holds = new Map<string, { wait: Promise<void>; release: () => void }>();
  private readonly failures = new Map<WorkKind, string[]>();

  constructor(private readonly options: FakeWorkshopOptions) {}

  /**
   * Jobs of this kind, or only those of one incident, wait from now on until the returned
   * function is called.
   */
  hold(kind: WorkKind, incidentId?: string): () => void {
    const key = incidentId === undefined ? kind : `${kind}:${incidentId}`;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.holds.set(key, { wait, release });
    return () => {
      if (this.holds.get(key)?.wait === wait) this.holds.delete(key);
      release();
    };
  }

  private held(kind: WorkKind, incidentId: string): Promise<void>[] {
    return [this.holds.get(kind), this.holds.get(`${kind}:${incidentId}`)].flatMap((held) =>
      held ? [held.wait] : [],
    );
  }

  /** The next job of this kind fails with this one-line reason. */
  failNext(kind: WorkKind, reason: string): void {
    this.failures.set(kind, [...(this.failures.get(kind) ?? []), reason]);
  }

  /** Like the real workshop, work is based on the main the incident names, else main's tip. */
  private base(incident: Incident): string {
    return incident.main?.sha ?? this.options.repository.main;
  }

  /** How many jobs of this kind have started. */
  count(kind: WorkKind): number {
    return this.calls.filter((call) => call.kind === kind).length;
  }

  private async start(kind: WorkKind, incidentId: string, signal: AbortSignal): Promise<void> {
    await Promise.all(this.held(kind, incidentId));
    if (signal.aborted) throw new Error("aborted");
    const ms =
      kind === "retest" ? (this.options.retestMs ?? this.options.stepMs) : this.options.stepMs;
    await delay(ms, signal);
    if (signal.aborted) throw new Error("aborted");
    const reason = this.failures.get(kind)?.shift();
    if (reason !== undefined) throw new Error(reason);
  }

  async diagnose(
    { incident, alert }: { incident: Incident; alert: AlertFacts },
    { signal, onStep }: WorkContext,
  ): Promise<Diagnosed> {
    this.calls.push({ kind: "diagnose", incidentId: incident.incidentId, detail: alert.issueId });
    const held = this.held("diagnose", incident.incidentId);
    const story = storyOf(incident.service);
    for (const step of story.steps) {
      onStep({ ...step, status: "running" });
      if (step.id === "fix") await Promise.all(held);
      if (signal.aborted) throw new Error("aborted");
      await delay(this.options.stepMs, signal);
      if (step.id === "fix") {
        const reason = this.failures.get("diagnose")?.shift();
        if (reason !== undefined) throw new Error(reason);
      }
      onStep({ ...step, status: "done" });
    }
    const repository = this.options.repository;
    const fix: Proposal | undefined =
      this.options.fix === false
        ? undefined
        : {
            summary: story.fix.summary,
            pullRequest: repository.openPullRequest(
              `fix/${incident.incidentId.toLowerCase()}-${story.fix.branch}`,
              story.fix.detail,
            ),
            tests: counted(story.tests.after),
            testedOn: this.base(incident),
          };
    return {
      rootCause: story.rootCause,
      ...(fix ? { fix } : {}),
      ...(this.options.blame === false ? {} : { suspectCommit: story.suspect }),
    };
  }

  async revise(
    { incident, instruction }: { incident: Incident; instruction: string },
    { signal }: WorkContext,
  ): Promise<Proposal> {
    this.calls.push({ kind: "revise", incidentId: incident.incidentId, detail: instruction });
    await this.start("revise", incident.incidentId, signal);
    const previous = slotProposal(incident, "fix");
    const story = storyOf(incident.service);
    return {
      summary: tweakedFixLine(instruction),
      pullRequest: {
        ...previous.pullRequest,
        headSha: this.options.repository.commit(),
        detail: tweakedDetail(previous.pullRequest.detail ?? story.fix.detail, instruction),
      },
      tests: counted(story.tests.after + 1),
      testedOn: this.base(incident),
    };
  }

  async prepare(
    input: { incident: Incident; proposal: "revert" | "rollback"; revertOf: string },
    { signal }: WorkContext,
  ): Promise<Proposal> {
    const { incident, proposal, revertOf } = input;
    this.calls.push({ kind: "prepare", incidentId: incident.incidentId, detail: proposal });
    await this.start("prepare", incident.incidentId, signal);
    const short = revertOf.slice(0, 7);
    const stage = incident.stage;
    const blamed = stage.phase === "ready" ? stage.revert?.commit.subject : undefined;
    const subject = proposal === "revert" && blamed !== undefined ? ` ${blamed}` : "";
    return {
      summary: fitToGlass(`Revert ${short}${subject}`, FIX_MAX_CHARS),
      pullRequest: this.options.repository.openPullRequest(
        `${proposal}/${incident.incidentId.toLowerCase()}-${short}`,
      ),
      tests: counted(storyOf(incident.service).tests.before),
      testedOn: this.base(incident),
    };
  }

  async retest(
    { incident, proposal }: { incident: Incident; proposal: Proposal },
    { signal }: WorkContext,
  ): Promise<Proposal> {
    this.calls.push({ kind: "retest", incidentId: incident.incidentId, detail: proposal.summary });
    await this.start("retest", incident.incidentId, signal);
    return {
      ...proposal,
      pullRequest: { ...proposal.pullRequest, headSha: this.options.repository.commit() },
      testedOn: this.base(incident),
    };
  }

  async release(incidentId: string): Promise<void> {
    this.released.push(incidentId);
  }

  async releaseAll(): Promise<void> {}
}

/** The proposal in a ready incident's slot, which revise and the fake need to start from. */
function slotProposal(incident: Incident, kind: "fix" | "revert"): Proposal {
  const stage = incident.stage;
  const slot = stage.phase === "ready" ? stage[kind] : undefined;
  if (!slot || !("proposal" in slot) || !slot.proposal) {
    throw new Error(`${incident.incidentId} has no ${kind} to revise`);
  }
  return slot.proposal;
}

export const DEFAULT_FAKE_TRANSCRIPT = "Also log a warning before returning 400";

export class FakeTranscriber implements Transcriber {
  readonly calls: { bytes: number; sampleRate: number }[] = [];

  /** An empty transcript makes every call fail, as a transcription service that heard nothing. */
  constructor(private readonly transcript: string = DEFAULT_FAKE_TRANSCRIPT) {}

  async transcribe(pcm: Uint8Array, sampleRate: number): Promise<string> {
    this.calls.push({ bytes: pcm.length, sampleRate });
    if (this.transcript === "") throw new Error("fake transcriber: FAKE_TRANSCRIPT is empty");
    return this.transcript;
  }
}

export class FakeSourceControl implements SourceControl {
  readonly mergeCalls: PullRequest[] = [];
  readonly closeCalls: { pullRequest: Pick<PullRequest, "number">; note: string }[] = [];
  readonly mainReads: string[] = [];
  private readonly merged = new Map<number, string>();
  /** Set by pushOutsideAgent: the branch head nobody tested. */
  private movedHead: string | undefined;
  private failure: Error | undefined;

  constructor(readonly repository: FakeRepository = new FakeRepository()) {}

  /** Simulates someone pushing a commit to a PR branch after its tests ran. */
  pushOutsideAgent(sha: string): void {
    this.movedHead = sha;
  }

  /** The next merges fail with this error until it is cleared with undefined. */
  failMerges(error: Error | undefined): void {
    this.failure = error;
  }

  async mainHead(): Promise<string> {
    this.mainReads.push(this.repository.main);
    return this.repository.main;
  }

  async mergedSha(pullRequest: Pick<PullRequest, "number">): Promise<string | undefined> {
    return this.merged.get(pullRequest.number);
  }

  async mergePullRequest(pullRequest: PullRequest): Promise<MergeResult> {
    this.mergeCalls.push(pullRequest);
    const already = this.merged.get(pullRequest.number);
    if (already) return { status: "MERGED", mergeSha: already };
    if (this.failure) throw this.failure;
    if (this.movedHead !== undefined && this.movedHead !== pullRequest.headSha) {
      throw new HeadMovedError(pullRequest.headSha, this.movedHead);
    }
    const mergeSha = this.repository.commit();
    this.repository.main = mergeSha;
    this.merged.set(pullRequest.number, mergeSha);
    return { status: "MERGED", mergeSha };
  }

  async closePullRequest(pullRequest: Pick<PullRequest, "number">, note: string): Promise<void> {
    this.closeCalls.push({ pullRequest, note });
  }
}

export class FakeChatChannel implements ChatChannel {
  readonly posts: ChatPost[] = [];

  constructor(private readonly options: { name: string; failWith?: Error }) {}

  async post(message: ChatPost): Promise<{ threadRef: string }> {
    this.posts.push(message);
    if (this.options.failWith) throw this.options.failWith;
    return { threadRef: message.threadRef ?? `${this.options.name}-${this.posts.length}` };
  }
}

export class FakeIncidentLog implements IncidentLog {
  readonly created: Incident[] = [];
  readonly needsHuman: { incident: Incident; reason: NeedsHumanReason }[] = [];
  readonly postMortems: { incident: Incident; details: PostMortemDetails; blocks: Block[] }[] = [];

  /** With a log, each post-mortem is also printed as the blocks Notion would receive. */
  constructor(private readonly options: { log?: (message: string) => void } = {}) {}

  async createIncident(incident: Incident): Promise<{ pageId: string }> {
    this.created.push(incident);
    return { pageId: `fake-notion-${incident.incidentId}` };
  }

  async markNeedsHuman(
    incident: Incident,
    { reason }: { reason: NeedsHumanReason },
  ): Promise<void> {
    this.needsHuman.push({ incident, reason });
  }

  async writePostMortem(
    incident: IncidentIn<"resolved">,
    details: PostMortemDetails,
  ): Promise<void> {
    const blocks = postMortemBlocks(incident, details);
    this.postMortems.push({ incident, details, blocks });
    this.options.log?.(
      `fake incident log: post-mortem for ${incident.incidentId}\n${blocks.map(plainText).join("\n")}`,
    );
  }
}

export class FakeRunbooks implements Runbooks {
  readonly queries: string[] = [];

  async search(query: string): Promise<RunbookMatch[]> {
    this.queries.push(query);
    if (/cart|null|undefined|price/i.test(query)) return [FAKE_RUNBOOK];
    return /inventory|reserve|stock/i.test(query) ? [FAKE_STOCK_RUNBOOK] : [];
  }
}

/**
 * The error series is fixed; the events after a merge are what the test records, each with the
 * time it happened.
 */
export class FakeMetrics implements Metrics {
  readonly seriesCalls: string[][] = [];
  private readonly events: { issueId: string; at: number }[] = [];

  record(issueId: string, at: number, count = 1): void {
    for (let i = 0; i < count; i++) this.events.push({ issueId, at });
  }

  async errorRateSeries(issueIds: string[]): Promise<number[]> {
    this.seriesCalls.push(issueIds);
    return FAKE_SERIES_BY_ISSUE[issueIds[0] ?? ""] ?? FAKE_ERROR_SERIES;
  }

  async eventsSince(issueIds: string[], sinceMs: number): Promise<number> {
    return this.events.filter((event) => issueIds.includes(event.issueId) && event.at >= sinceMs)
      .length;
  }
}

export interface FakePorts extends Ports {
  repository: FakeRepository;
  workshop: FakeWorkshop;
  sourceControl: FakeSourceControl;
  chat: FakeChatChannel[];
  incidentLog: FakeIncidentLog;
  runbooks: FakeRunbooks;
  metrics: FakeMetrics;
  transcriber: FakeTranscriber;
}

export function createFakePorts(options: {
  stepMs: number;
  blame?: boolean;
  fix?: boolean;
  chatFailsWith?: Error;
  transcript?: string;
  repository?: FakeRepository;
}): FakePorts {
  const repository = options.repository ?? new FakeRepository();
  return {
    repository,
    workshop: new FakeWorkshop({
      repository,
      stepMs: options.stepMs,
      ...(options.blame === undefined ? {} : { blame: options.blame }),
      ...(options.fix === undefined ? {} : { fix: options.fix }),
    }),
    sourceControl: new FakeSourceControl(repository),
    chat: [new FakeChatChannel({ name: "fake-chat", failWith: options.chatFailsWith })],
    incidentLog: new FakeIncidentLog(),
    runbooks: new FakeRunbooks(),
    metrics: new FakeMetrics(),
    transcriber: new FakeTranscriber(options.transcript),
  };
}
