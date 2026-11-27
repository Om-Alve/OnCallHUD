// The old single-incident fixer's port, kept only so apps/server/src/fixer/ compiles until the
// workshop branch replaces it. Nothing else uses this file; it goes when that branch merges.
import {
  type Diagnosis,
  FIX_MAX_CHARS,
  fitToGlass,
  type Incident,
  PR_DETAIL_LINE_MAX_CHARS,
  type ProgressStep,
  type PullRequestDetail,
} from "@oncall-hud/protocol";

export type AlertLevel = "fatal" | "error" | "warning" | "info" | "debug";
export interface StackFrame {
  file: string;
  line: number;
  function: string;
  inApp: boolean;
}
export interface Alert {
  issueId: string;
  service: string;
  title: string;
  culprit: string;
  issueUrl: string;
  level: AlertLevel;
  firstSeenAt?: number;
  stack?: StackFrame[];
}
export type OnProgress = (step: ProgressStep) => void;
export interface Fixer {
  diagnose(alert: Alert, onProgress: OnProgress): Promise<Diagnosis>;
  tweak(incident: Incident, instruction: string, onProgress: OnProgress): Promise<Diagnosis>;
  release(incident: Incident): Promise<void>;
  releaseAll(): Promise<void>;
}

const FAKE_RUNBOOK = {
  title: "Null Cart Guard",
  notionPageId: "fake-runbook-4",
  steps: [
    "Confirm errors started with the last deploy",
    "Guard empty cart and return 400",
    "Watch the error rate return to baseline",
  ],
};

const FAKE_DIAGNOSIS: Diagnosis = {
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
const FAKE_TWEAKED_HEAD = "9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7a8b9c0";

const FAKE_STEPS: Omit<ProgressStep, "status">[] = [
  { id: "trace", label: "Pulled stack trace (checkout.ts:84)" },
  { id: "runbook", label: "Matched Notion Runbook #4 (Null Cart Guard)" },
  { id: "fix", label: "Claude drafting fix & running test suite..." },
];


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
function tweakedDetail(instruction: string): PullRequestDetail {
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
function tweakedFixLine(instruction: string): string {
  const words = instruction
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/^(?:also|please|and|then)\s+/i, "");
  const line = words.charAt(0).toUpperCase() + words.slice(1);
  return fitToGlass(line || "Guard empty cart -> return 400", FIX_MAX_CHARS);
}

