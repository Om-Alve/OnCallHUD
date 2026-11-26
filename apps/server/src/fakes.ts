import {
  type Diagnosis,
  FIX_MAX_CHARS,
  fitToGlass,
  type Incident,
  PR_DETAIL_LINE_MAX_CHARS,
  type ProgressStep,
  type PullRequest,
  type PullRequestDetail,
  type PullRequestStatus,
} from "@oncall-hud/protocol";
import { type Block, plainText } from "./notion/blocks";
import { postMortemBlocks } from "./notion/post-mortem";
import {
  type Alert,
  type ChatChannel,
  type ChatPost,
  type Fixer,
  HeadMovedError,
  type IncidentLog,
  type Metrics,
  type NeedsHumanReason,
  type OnProgress,
  type Ports,
  type PostMortemDetails,
  type RunbookMatch,
  type Runbooks,
  type SourceControl,
  type Transcriber,
} from "./ports";

const FAKE_RUNBOOK: RunbookMatch = {
  title: "Null Cart Guard",
  notionPageId: "fake-runbook-4",
  steps: [
    "Confirm errors started with the last deploy",
    "Guard empty cart and return 400",
    "Watch the error rate return to baseline",
  ],
};

export const FAKE_DIAGNOSIS: Diagnosis = {
  rootCauseOneLiner: "Null cart.items in v2.14.3",
  proposedFixOneLiner: "Guard empty cart -> return 400",
  pullRequest: {
    number: 412,
    url: "https://github.com/acme/checkout-api/pull/412",
    branch: "fix/inc-204-null-cart-guard",
    testsPassed: 18,
    testsTotal: 18,
    status: "DRAFT",
    headSha: "4f6c2a1e9b0d3c5a7e8f9a0b1c2d3e4f5a6b7c8d",
    detail: {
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
    },
  },
  matchedRunbook: { ...FAKE_RUNBOOK, checkedSteps: [] },
};

/** The fake PR's head after a revision. */
export const FAKE_TWEAKED_HEAD = "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0";

const FAKE_STEPS: Omit<ProgressStep, "status">[] = [
  { id: "trace", label: "Pulled stack trace (checkout.ts:84)" },
  { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)" },
  { id: "fix", label: "Claude drafting fix & running test suite..." },
];

const FAKE_ERROR_SERIES = [2, 1, 2, 3, 2, 1, 2, 2, 3, 2, 4, 9, 18, 31, 42];

function delay(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export class FakeFixer implements Fixer {
  readonly diagnoseCalls: Alert[] = [];
  readonly tweakCalls: { incidentId: string; instruction: string }[] = [];
  readonly released: string[] = [];

  constructor(private readonly options: { stepMs: number; failWith?: Error }) {}

  async diagnose(alert: Alert, onProgress: OnProgress): Promise<Diagnosis> {
    this.diagnoseCalls.push(alert);
    for (const step of FAKE_STEPS) {
      onProgress({ ...step, status: "running" });
      await delay(this.options.stepMs);
      if (this.options.failWith) throw this.options.failWith;
      onProgress({ ...step, status: "done" });
    }
    return FAKE_DIAGNOSIS;
  }

  async tweak(incident: Incident, instruction: string): Promise<Diagnosis> {
    this.tweakCalls.push({ incidentId: incident.incidentId, instruction });
    await delay(this.options.stepMs);
    if (this.options.failWith) throw this.options.failWith;
    return {
      ...FAKE_DIAGNOSIS,
      proposedFixOneLiner: tweakedFixLine(instruction),
      pullRequest: {
        ...FAKE_DIAGNOSIS.pullRequest,
        testsPassed: 19,
        testsTotal: 19,
        headSha: FAKE_TWEAKED_HEAD,
        detail: tweakedDetail(instruction),
      },
    };
  }

  async release(incident: Incident): Promise<void> {
    this.released.push(incident.incidentId);
  }

  async releaseAll(): Promise<void> {}
}

/** The fake PR's diff after a revision: one more added line that quotes the instruction. */
export function tweakedDetail(instruction: string): PullRequestDetail {
  const detail = FAKE_DIAGNOSIS.pullRequest.detail as PullRequestDetail;
  const added = `+    console.warn(${JSON.stringify(instruction)});`;
  const lines = [...detail.lines];
  lines.splice(lines.indexOf("+  if (cart.items.length === 0) {") + 1, 0, added);
  lines[0] = "src/checkout.ts +4 -1";
  return {
    ...detail,
    files: [{ path: "src/checkout.ts", additions: 4, deletions: 1 }, ...detail.files.slice(1)],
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
  return fitToGlass(line || "Guard empty cart -> return 400", FIX_MAX_CHARS);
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
  /** Set by pushOutsideAgent: the branch head the agent did not push. */
  private movedHead: string | undefined;

  constructor(private readonly options: { mergeFailsWith?: Error } = {}) {}

  /** Simulates someone pushing a commit to the PR branch after the agent's tests ran. */
  pushOutsideAgent(sha: string): void {
    this.movedHead = sha;
  }

  async mergePullRequest(pullRequest: PullRequest): Promise<PullRequestStatus> {
    this.mergeCalls.push(pullRequest);
    if (this.options.mergeFailsWith) throw this.options.mergeFailsWith;
    if (this.movedHead !== undefined && this.movedHead !== pullRequest.headSha) {
      throw new HeadMovedError(pullRequest.headSha, this.movedHead);
    }
    return "MERGED";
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
  readonly postMortems: { incident: Incident; mttrMs: number; blocks: Block[] }[] = [];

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

  async writePostMortem(incident: Incident, details: PostMortemDetails): Promise<void> {
    const blocks = incident.phase === "resolved" ? postMortemBlocks(incident, details) : [];
    this.postMortems.push({ incident, mttrMs: details.mttrMs, blocks });
    this.options.log?.(
      `fake incident log: post-mortem for ${incident.incidentId}\n${blocks.map(plainText).join("\n")}`,
    );
  }
}

export class FakeRunbooks implements Runbooks {
  readonly queries: string[] = [];

  async search(query: string): Promise<RunbookMatch[]> {
    this.queries.push(query);
    return /cart|null|undefined|price/i.test(query) ? [FAKE_RUNBOOK] : [];
  }
}

export class FakeMetrics implements Metrics {
  readonly calls: Alert[] = [];

  async errorRateSeries(alert: Alert): Promise<number[]> {
    this.calls.push(alert);
    return FAKE_ERROR_SERIES;
  }
}

export interface FakePorts extends Ports {
  fixer: FakeFixer;
  sourceControl: FakeSourceControl;
  chat: FakeChatChannel[];
  incidentLog: FakeIncidentLog;
  runbooks: FakeRunbooks;
  metrics: FakeMetrics;
  transcriber: FakeTranscriber;
}

export function createFakePorts(options: {
  stepMs: number;
  fixerFailsWith?: Error;
  mergeFailsWith?: Error;
  chatFailsWith?: Error;
  transcript?: string;
}): FakePorts {
  return {
    fixer: new FakeFixer({ stepMs: options.stepMs, failWith: options.fixerFailsWith }),
    sourceControl: new FakeSourceControl({ mergeFailsWith: options.mergeFailsWith }),
    chat: [new FakeChatChannel({ name: "fake-chat", failWith: options.chatFailsWith })],
    incidentLog: new FakeIncidentLog(),
    runbooks: new FakeRunbooks(),
    metrics: new FakeMetrics(),
    transcriber: new FakeTranscriber(options.transcript),
  };
}
