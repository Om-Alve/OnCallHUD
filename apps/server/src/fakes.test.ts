import { groupKey, type Incident } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { type DemoCrash, demoAlert } from "./demo-alerts";
import { FakeMetrics, FakeRepository, FakeRunbooks, FakeWorkshop, tweakedDetail } from "./fakes";
import { sampleQueued } from "./samples";

const context = () => ({
  signal: new AbortController().signal,
  onStep: () => {},
  beforePush: () => {},
});

async function diagnosed(crash: DemoCrash) {
  const alert = demoAlert(crash);
  const workshop = new FakeWorkshop({ repository: new FakeRepository(), stepMs: 0 });
  const incident = sampleQueued(alert, 0);
  const result = await workshop.diagnose({ incident, alert }, context());
  const ready: Incident = {
    ...incident,
    stage: {
      phase: "ready",
      rootCause: result.rootCause,
      ...(result.fix ? { fix: { status: "tested", proposal: result.fix } } : {}),
      ...(result.suspectCommit
        ? { revert: { status: "preparing", commit: result.suspectCommit } }
        : {}),
    },
  };
  const revert = await workshop.prepare(
    { incident: ready, proposal: "revert", revertOf: result.suspectCommit?.sha ?? "" },
    context(),
  );
  return { alert, result, revert };
}

describe("the demo crashes in fake mode", () => {
  it("tell the checkout story for checkout-api", async () => {
    const { alert, result, revert } = await diagnosed("checkout");
    expect([alert.service, alert.culprit, alert.title]).toEqual([
      "checkout-api",
      "POST /checkout",
      "TypeError: Cannot read properties of undefined (reading 'price')",
    ]);
    expect(result).toMatchObject({
      rootCause: "Null cart.items in v2.14.3",
      fix: {
        summary: "Guard empty cart -> return 400",
        pullRequest: { branch: "fix/inc-204-null-cart-guard" },
        tests: { passed: 18, total: 18 },
      },
      suspectCommit: { subject: "Add first-item promotion" },
    });
    expect(revert).toMatchObject({
      summary: "Revert 3f2a1c9 Add first-item promotion",
      tests: { passed: 17, total: 17 },
    });
  });

  it("tell a story of its own for the inventory crash, in inventory-api", async () => {
    const { alert, result, revert } = await diagnosed("inventory");
    expect([alert.service, alert.culprit, alert.title, alert.release]).toEqual([
      "inventory-api",
      "POST /inventory/reserve",
      "RangeError: Invalid array length",
      "inventory-api@1.8.0",
    ]);
    expect(result).toMatchObject({
      rootCause: "Negative qty reaches reserveStock",
      fix: {
        summary: "Reject qty < 1 with 400 before reserving",
        pullRequest: { branch: "fix/inc-204-reject-bad-quantity" },
        tests: { passed: 24, total: 24 },
      },
      suspectCommit: {
        sha: "8c41d07e5a9b3f26d1e0c7b4a5938f2e1d6c0b79",
        subject: "Let carts edit quantities",
      },
    });
    expect(result.fix?.pullRequest.detail?.files.map((f) => f.path)).toEqual([
      "src/inventory.ts",
      "test/inventory.test.ts",
    ]);
    expect(revert).toMatchObject({
      summary: "Revert 8c41d07 Let carts edit quantities",
      tests: { passed: 23, total: 23 },
    });
  });

  it("group checkout-preview with checkout and inventory apart from both", () => {
    const key = (crash: DemoCrash) => groupKey(demoAlert(crash));
    expect(key("checkout-preview")).toBe(key("checkout"));
    expect(key("inventory")).not.toBe(key("checkout"));
    expect(demoAlert("checkout-preview")).toMatchObject({
      service: "checkout-api",
      culprit: "POST /checkout/preview",
    });
  });

  it("find each crash its own runbook and error rate", async () => {
    const runbooks = new FakeRunbooks();
    const metrics = new FakeMetrics();
    const peak = async (crash: DemoCrash) =>
      Math.max(...(await metrics.errorRateSeries([demoAlert(crash).issueId])));
    const runbook = async (crash: DemoCrash) => {
      const alert = demoAlert(crash);
      return (await runbooks.search(`${alert.title} ${alert.culprit}`))[0]?.title;
    };
    expect([await runbook("checkout"), await runbook("inventory")]).toEqual([
      "Null Cart Guard",
      "Stock Reservation Errors",
    ]);
    expect([await peak("checkout"), await peak("inventory")]).toEqual([42, 9]);
  });
});

describe("tweakedDetail", () => {
  it("adds the instruction after the first added line and counts it on the first file", () => {
    const detail = tweakedDetail(
      {
        title: "t",
        files: [
          { path: "src/inventory.ts", additions: 3, deletions: 0 },
          { path: "test/inventory.test.ts", additions: 3, deletions: 0 },
        ],
        lines: ["src/inventory.ts +3 -0", "@@ line 38", " a", "+b", "+c"],
        omittedLines: 0,
      },
      "Log the sku",
    );
    expect(detail.lines).toEqual([
      "src/inventory.ts +4 -0",
      "@@ line 38",
      " a",
      "+b",
      '+    console.warn("Log the sku");',
      "+c",
    ]);
    expect(detail.files[0]).toEqual({ path: "src/inventory.ts", additions: 4, deletions: 0 });
  });
});
