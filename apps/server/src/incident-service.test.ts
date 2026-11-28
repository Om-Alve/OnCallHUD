import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AlertFacts,
  type BoardMessage,
  type Incident,
  type ProposalKind,
  RESTART_NOTICES,
  transition,
} from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { DEFAULT_HANDLES } from "./chat-text";
import { demoAlert } from "./demo-alerts";
import {
  createFakePorts,
  type FakePorts,
  FakeRepository,
  FakeSourceControl,
  FakeWorkshop,
} from "./fakes";
import {
  type CommandResult,
  IncidentService,
  MERGE_POLL_MS,
  RETRY_FIRST_MS,
} from "./incident-service";
import type { Ports } from "./ports";
import { repositories } from "./repositories";
import { FileStateStore, fakeRepositoryFile, MemoryStateStore, type StateStore } from "./state";
import { routedWorkshop } from "./workshop";

const T0 = 1_764_000_000_000;
const WATCH = { ms: 300_000, graceMs: 60_000 };
const REPOSITORY = "acme/checkout-api";
const INVENTORY_REPOSITORY = "acme/inventory-api";

const CHECKOUT = demoAlert("checkout");
const PREVIEW = demoAlert("checkout-preview");
const INVENTORY = demoAlert("inventory");

/** An alert of its own group: another issue thrown in another function of the release. */
function otherCrash(issueId: string, fn: string): AlertFacts {
  const [frame, ...rest] = INVENTORY.stack ?? [];
  return {
    ...INVENTORY,
    issueId,
    title: `Error in ${fn}`,
    issueUrl: `https://none-w04.sentry.io/issues/${issueId}/`,
    ...(frame ? { stack: [{ ...frame, function: fn }, ...rest] } : {}),
  };
}

/** A clock whose timers fire, in order, only when the test advances it. */
function fakeClock(start: number) {
  let now = start;
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  return {
    now: () => now,
    setTimer(fn: () => void, ms: number) {
      const timer = { at: now + ms, fn, done: false };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = timers
          .filter((timer) => !timer.done && timer.at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = Math.max(now, next.at);
        next.done = true;
        next.fn();
        await flush();
      }
      now = until;
      await flush();
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

interface Setup {
  maxAgents?: number;
  blame?: boolean;
  state?: StateStore;
  repository?: FakeRepository;
  /** GitHub as the server before a restart left it. */
  sourceControl?: FakeSourceControl;
  /** A second repository, which the fixes of inventory-api go to. */
  inventory?: FakeRepository;
  start?: number;
}

async function setup(options: Setup = {}) {
  const ports: FakePorts = createFakePorts({
    stepMs: 0,
    blame: options.blame ?? false,
    ...(options.repository ? { repository: options.repository } : {}),
  });
  if (options.sourceControl) ports.sourceControl = options.sourceControl;
  const clock = fakeClock(options.start ?? T0);
  const logged: string[] = [];
  const state = options.state ?? new MemoryStateStore();
  const inventory = options.inventory && {
    repository: options.inventory,
    sourceControl: new FakeSourceControl(options.inventory),
    workshop: new FakeWorkshop({
      repository: options.inventory,
      stepMs: 0,
      blame: options.blame ?? false,
    }),
  };
  const routed: Ports | undefined = inventory && {
    ...ports,
    workshop: routedWorkshop(
      new Map([
        [REPOSITORY, ports.workshop],
        [INVENTORY_REPOSITORY, inventory.workshop],
      ]),
    ),
    sourceControlOf: (repository) =>
      repository === INVENTORY_REPOSITORY ? inventory.sourceControl : ports.sourceControl,
  };
  const service = new IncidentService({
    ports: routed ?? ports,
    services: ["checkout-api"],
    handles: DEFAULT_HANDLES,
    repositories: repositories(
      REPOSITORY,
      new Map(inventory ? [["inventory-api", INVENTORY_REPOSITORY]] : []),
    ),
    maxAgents: options.maxAgents ?? 2,
    watch: WATCH,
    now: clock.now,
    state,
    setTimer: clock.setTimer,
    log: (message) => logged.push(message),
  });
  const boards: BoardMessage[] = [];
  service.subscribe((message) => boards.push(message));
  await service.start();

  const incident = (incidentId: string): Incident => {
    const found = service.board().incidents.find((open) => open.incidentId === incidentId);
    if (!found) throw new Error(`${incidentId} is not open`);
    return found;
  };
  const phaseOf = (incidentId: string): string =>
    service.board().incidents.find((open) => open.incidentId === incidentId)?.stage.phase ??
    service.board().recent.find((closed) => closed.incidentId === incidentId)?.stage.phase ??
    "unknown";
  /** The PR head of a proposal as the lens would show it. */
  const headOf = (incidentId: string, kind: ProposalKind): string => {
    const stage = incident(incidentId).stage;
    const slot =
      stage.phase === "ready"
        ? kind === "fix"
          ? stage.fix
          : stage.revert
        : stage.phase === "regressed"
          ? stage.rollback
          : undefined;
    const proposal = slot && "proposal" in slot ? slot.proposal : undefined;
    if (!proposal) throw new Error(`${incidentId} shows no ${kind}`);
    return proposal.pullRequest.headSha;
  };
  const accept = (incidentId: string, proposal: ProposalKind = "fix"): CommandResult =>
    service.command({
      type: "ACCEPT",
      incidentId,
      proposal,
      headSha: headOf(incidentId, proposal),
    });
  const chat = () =>
    ports.chat.flatMap((channel) => channel.posts.map((post) => `${post.audience}: ${post.text}`));
  return {
    service,
    ports,
    inventory,
    clock,
    logged,
    boards,
    state,
    incident,
    phaseOf,
    headOf,
    accept,
    chat,
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

async function openReady(options: Setup = {}): Promise<Harness> {
  const harness = await setup(options);
  harness.service.receiveAlert(CHECKOUT);
  await flush();
  expect(harness.phaseOf("INC-204")).toBe("ready");
  return harness;
}

/** Accepts the fix of a ready incident and lets the undo window run out and the merge land. */
async function merge(harness: Harness, incidentId: string, kind: ProposalKind = "fix") {
  expect(harness.accept(incidentId, kind)).toEqual({ ok: true });
  await harness.clock.advance(3000);
}

describe("two repositories", () => {
  async function bothReady() {
    const repository = new FakeRepository(INVENTORY_REPOSITORY);
    const inventoryMain = repository.pushToMain();
    const harness = await setup({ inventory: repository });
    harness.service.receiveAlert(CHECKOUT);
    harness.service.receiveAlert(INVENTORY);
    await flush();
    if (!harness.inventory) throw new Error("expected the inventory repository");
    return { ...harness, inventory: harness.inventory, inventoryMain };
  }

  it("opens each service's incident on its own repository, with that repository's main and PR", async () => {
    const { ports, inventory, inventoryMain, incident } = await bothReady();
    expect(incident("INC-204")).toMatchObject({
      repository: REPOSITORY,
      main: { sha: ports.repository.main },
      stage: { phase: "ready", fix: { proposal: { testedOn: ports.repository.main } } },
    });
    expect(incident("INC-205")).toMatchObject({
      repository: INVENTORY_REPOSITORY,
      main: { sha: inventoryMain },
      stage: { phase: "ready", fix: { proposal: { testedOn: inventoryMain } } },
    });
    expect(ports.workshop.calls.map((call) => call.incidentId)).toEqual(["INC-204"]);
    expect(inventory.workshop.calls.map((call) => call.incidentId)).toEqual(["INC-205"]);
    expect(ports.repository.openPullRequests().map((pull) => pull.number)).toEqual([412]);
    expect(inventory.repository.openPullRequests().map((pull) => pull.number)).toEqual([412]);
  });

  it("merges on one repository without sending the other's fix back to re-test", async () => {
    const harness = await bothReady();
    const { ports, inventory, inventoryMain, incident, phaseOf } = harness;
    await merge(harness, "INC-204");
    expect(phaseOf("INC-204")).toBe("watching");
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);
    expect(inventory.sourceControl.mergeCalls).toEqual([]);
    expect(incident("INC-205")).toMatchObject({
      main: { sha: inventoryMain },
      stage: { phase: "ready", fix: { status: "tested" } },
    });
    expect(inventory.workshop.count("retest")).toBe(0);

    await merge(harness, "INC-205");
    expect(phaseOf("INC-205")).toBe("watching");
    expect(inventory.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);
    expect(inventory.repository.main).not.toBe(inventoryMain);
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);
  });

  it("re-tests only the incidents of the repository whose main someone pushed to", async () => {
    const harness = await bothReady();
    const { ports, inventory, incident } = harness;
    const pushed = inventory.repository.pushToMain();
    await merge(harness, "INC-205");
    expect(inventory.sourceControl.mergeCalls).toEqual([]);
    expect(incident("INC-205")).toMatchObject({ main: { sha: pushed } });
    expect(inventory.workshop.count("retest")).toBe(1);
    expect(incident("INC-204")).toMatchObject({
      main: { sha: ports.repository.main },
      stage: { phase: "ready", fix: { status: "tested" } },
    });
    expect(ports.workshop.count("retest")).toBe(0);
  });

  it("closes a rejected incident's PR on its own repository, and releases its checkouts", async () => {
    const { service, ports, inventory } = await bothReady();
    service.command({ type: "REJECT", incidentId: "INC-205" });
    await flush();
    expect(inventory.sourceControl.closeCalls.map((call) => call.pullRequest.number)).toEqual([
      412,
    ]);
    expect(inventory.repository.openPullRequests()).toEqual([]);
    expect(ports.sourceControl.closeCalls).toEqual([]);
    expect(ports.repository.openPullRequests().map((pull) => pull.number)).toEqual([412]);
    expect(inventory.workshop.released).toEqual(["INC-205"]);
  });
});

describe("alert intake", () => {
  it("opens one incident per issue that does not share a group, each with its own agent", async () => {
    const { service, ports, boards, phaseOf, incident } = await setup();
    expect(service.receiveAlert(CHECKOUT)).toEqual({ incidentId: "INC-204", outcome: "opened" });
    expect(service.receiveAlert(INVENTORY)).toEqual({ incidentId: "INC-205", outcome: "opened" });
    await flush();

    expect(phaseOf("INC-204")).toBe("ready");
    expect(phaseOf("INC-205")).toBe("ready");
    expect(ports.workshop.calls.filter((call) => call.kind === "diagnose")).toEqual([
      { kind: "diagnose", incidentId: "INC-204", detail: CHECKOUT.issueId },
      { kind: "diagnose", incidentId: "INC-205", detail: INVENTORY.issueId },
    ]);
    expect(incident("INC-205")).toMatchObject({
      service: "inventory-api",
      repository: REPOSITORY,
      issues: [{ issueId: INVENTORY.issueId, events: 1 }],
      main: { sha: ports.repository.main },
      notionIncidentPageId: "fake-notion-INC-205",
    });
    const first = boards.find((board) => board.incidents.length === 1);
    expect(first?.incidents[0]?.stage.phase).toBe("diagnosing");
    expect(ports.incidentLog.created.map((created) => created.incidentId)).toEqual([
      "INC-204",
      "INC-205",
    ]);
  });

  it("hands the agent the runbook the intake matched", async () => {
    const { service, ports } = await setup();
    const runbooks: (string | undefined)[] = [];
    const diagnose = ports.workshop.diagnose.bind(ports.workshop);
    ports.workshop.diagnose = (input, context) => {
      runbooks.push(input.incident.runbook?.title);
      return diagnose(input, context);
    };
    let answer: (matches: Awaited<ReturnType<typeof ports.runbooks.search>>) => void = () => {};
    ports.runbooks.search = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    service.receiveAlert(CHECKOUT);
    await flush();
    expect(runbooks).toEqual([]);
    answer([{ title: "Null Cart Guard", notionPageId: "rb-4", steps: ["Guard the cart"] }]);
    await flush();
    expect(runbooks).toEqual(["Null Cart Guard"]);
  });

  it("counts a repeat of a known issue on its incident instead of opening another", async () => {
    const { service, incident } = await openReady();
    const later = { ...CHECKOUT, firstSeenAt: T0 + 5000 };
    expect(service.receiveAlert(later)).toEqual({ incidentId: "INC-204", outcome: "seen" });
    expect(service.board().incidents).toHaveLength(1);
    expect(incident("INC-204").issues).toEqual([
      expect.objectContaining({ issueId: CHECKOUT.issueId, events: 2, lastSeenAt: T0 + 5000 }),
    ]);
  });

  it("joins a new issue thrown in the same function of the same release to the open incident", async () => {
    const { service, ports, incident } = await openReady();
    const warning = { ...PREVIEW, level: "warning" as const };
    expect(service.receiveAlert(warning)).toEqual({ incidentId: "INC-204", outcome: "joined" });
    await flush();
    expect(service.board().incidents).toHaveLength(1);
    expect(incident("INC-204").issues.map((issue) => issue.issueId)).toEqual([
      CHECKOUT.issueId,
      PREVIEW.issueId,
    ]);
    expect(incident("INC-204").severity).toBe("P1");
    expect(ports.workshop.count("diagnose")).toBe(1);
    // Its errors count in the incident's series from the next refresh on.
    expect(ports.metrics.seriesCalls.at(-1)).toEqual([CHECKOUT.issueId]);
  });

  it("raises a P2 incident to P1 when an error joins it", async () => {
    const { service, incident } = await setup();
    service.receiveAlert({ ...CHECKOUT, level: "warning" });
    expect(incident("INC-204").severity).toBe("P2");
    service.receiveAlert(PREVIEW);
    expect(incident("INC-204").severity).toBe("P1");
  });
});

describe("the agent limit", () => {
  it("queues the third incident while two agents run and starts it when one finishes", async () => {
    const { service, ports, phaseOf, chat } = await setup({ maxAgents: 2 });
    const releaseFirst = ports.workshop.hold("diagnose", "INC-204");
    const releaseSecond = ports.workshop.hold("diagnose", "INC-205");
    service.receiveAlert(CHECKOUT);
    service.receiveAlert(INVENTORY);
    service.receiveAlert(otherCrash("7867364200", "restock"));
    await flush();

    expect(service.board().agents).toEqual({ running: 2, max: 2 });
    expect([phaseOf("INC-204"), phaseOf("INC-205"), phaseOf("INC-206")]).toEqual([
      "diagnosing",
      "diagnosing",
      "queued",
    ]);
    expect(ports.workshop.count("diagnose")).toBe(2);
    expect(chat()[2]).toMatch(
      /^incidents: 🚨 P1 Detected — waiting for a free Claude agent INC-206/,
    );
    expect(
      service
        .board()
        .incidents.map((open) => open.incidentId)
        .at(-1),
    ).toBe("INC-206");

    releaseSecond();
    await flush();
    expect(phaseOf("INC-205")).toBe("ready");
    expect(phaseOf("INC-206")).toBe("ready");
    expect(phaseOf("INC-204")).toBe("diagnosing");
    expect(ports.workshop.calls.map((call) => `${call.kind} ${call.incidentId}`)).toEqual([
      "diagnose INC-204",
      "diagnose INC-205",
      "diagnose INC-206",
    ]);
    releaseFirst();
    await flush();
    expect(service.board().agents).toEqual({ running: 0, max: 2 });
  });

  it("starts the waiting incident when a running one fails", async () => {
    const { service, ports, phaseOf, chat } = await setup({ maxAgents: 1 });
    const release = ports.workshop.hold("diagnose", "INC-204");
    ports.workshop.failNext("diagnose", "Agent gave up: no accepted fix after 8 model turns");
    service.receiveAlert(CHECKOUT);
    service.receiveAlert(INVENTORY);
    await flush();
    expect(phaseOf("INC-205")).toBe("queued");
    release();
    await flush();
    expect(phaseOf("INC-204")).toBe("failed");
    expect(phaseOf("INC-205")).toBe("ready");
    expect(chat().filter((text) => text.includes(DEFAULT_HANDLES.backup))).toEqual([
      expect.stringContaining("INC-204"),
    ]);
  });
});

describe("proposals", () => {
  it("prepares the revert of the blamed commit beside the fix and pings once both are named", async () => {
    const { ports, incident, chat } = await openReady({ blame: true });
    expect(incident("INC-204").stage).toMatchObject({
      phase: "ready",
      fix: { status: "tested" },
      revert: {
        status: "tested",
        commit: { subject: "Add first-item promotion" },
        proposal: { summary: "Revert 3f2a1c9 Add first-item promotion" },
      },
    });
    expect(ports.workshop.calls.map((call) => `${call.kind} ${call.detail}`)).toEqual([
      `diagnose ${CHECKOUT.issueId}`,
      "prepare revert",
    ]);
    expect(chat().filter((text) => text.includes("root-caused"))).toEqual([
      expect.stringContaining("fix PR #412 (18/18 tests ✓) and revert of 3f2a1c9 (preparing)"),
    ]);
    expect(chat().find((text) => text.includes("root-caused"))).toContain(DEFAULT_HANDLES.onCall);
  });

  it("revises the fix on the engineer's words and keeps the revert acceptable meanwhile", async () => {
    const { service, ports, incident, accept, chat } = await openReady({ blame: true });
    const release = ports.workshop.hold("revise");
    expect(
      service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also log it" }),
    ).toEqual({ ok: true });
    await flush();
    expect(incident("INC-204").stage).toMatchObject({
      fix: { status: "revising", instruction: "Also log it" },
      revert: { status: "tested" },
    });
    expect(
      service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "x y" }),
    ).toEqual({
      ok: false,
      code: "illegal_command",
      message: "Claude is still revising the fix. Wait for the new card.",
      incidentId: "INC-204",
    });
    release();
    await flush();
    expect(incident("INC-204").stage).toMatchObject({
      fix: {
        status: "tested",
        proposal: { summary: "Log it", appliedTweaks: [{ instruction: "Also log it" }] },
      },
    });
    expect(chat().filter((text) => text.includes("asked Claude"))).toHaveLength(1);
    expect(accept("INC-204", "revert")).toEqual({ ok: true });
  });

  it("keeps the old version acceptable with a notice when a revision fails", async () => {
    const { service, ports, incident, accept } = await openReady();
    ports.workshop.failNext("revise", "tests failed");
    service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Also log it" });
    await flush();
    expect(incident("INC-204").stage).toMatchObject({
      fix: { status: "tested" },
      notice: "Revision failed: tests failed",
    });
    expect(accept("INC-204")).toEqual({ ok: true });
  });
});

describe("accept, undo and merge", () => {
  it("merges only when the undo window runs out, and not at all after an undo", async () => {
    const harness = await openReady();
    const { service, ports, clock, phaseOf, accept } = harness;
    expect(accept("INC-204")).toEqual({ ok: true });
    await clock.advance(2999);
    expect(phaseOf("INC-204")).toBe("undo_window");
    expect(service.command({ type: "UNDO_ACCEPT", incidentId: "INC-204" })).toEqual({ ok: true });
    await clock.advance(10_000);
    expect(phaseOf("INC-204")).toBe("ready");
    expect(ports.sourceControl.mergeCalls).toEqual([]);

    await merge(harness, "INC-204");
    expect(phaseOf("INC-204")).toBe("watching");
    expect(ports.sourceControl.mergeCalls).toHaveLength(1);
  });

  it("sends the other tested fix to re-testing after a merge and refuses it until it passes again", async () => {
    const harness = await setup();
    const { service, ports, incident, headOf, accept } = harness;
    service.receiveAlert(CHECKOUT);
    service.receiveAlert(INVENTORY);
    await flush();
    const release = ports.workshop.hold("retest");
    const staleHead = headOf("INC-205", "fix");

    await merge(harness, "INC-204");
    const mergeSha = ports.repository.main;
    expect(harness.phaseOf("INC-204")).toBe("watching");
    expect(incident("INC-205")).toMatchObject({
      main: { sha: mergeSha, mergedBy: "INC-204" },
      stage: { fix: { status: "retesting", mergedBy: "INC-204" } },
    });
    expect(accept("INC-205")).toEqual({
      ok: false,
      code: "not_acceptable",
      message: "Re-testing: INC-204 merged first",
      incidentId: "INC-205",
    });

    release();
    await flush();
    expect(incident("INC-205").stage).toMatchObject({
      fix: { status: "tested", proposal: { testedOn: mergeSha } },
    });
    const refused = service.command({
      type: "ACCEPT",
      incidentId: "INC-205",
      proposal: "fix",
      headSha: staleHead,
    });
    expect(refused).toMatchObject({ message: "The PR changed since the lens showed it" });
    expect(accept("INC-205")).toEqual({ ok: true });
    expect(ports.workshop.calls.filter((call) => call.kind === "retest")).toEqual([
      { kind: "retest", incidentId: "INC-205", detail: "Reject qty < 1 with 400 before reserving" },
    ]);
  });

  it("takes an accept during another incident's undo window and merges them one at a time", async () => {
    const harness = await setup();
    const { service, ports, clock, incident, phaseOf, accept } = harness;
    service.receiveAlert(CHECKOUT);
    service.receiveAlert(INVENTORY);
    await flush();

    expect(accept("INC-204")).toEqual({ ok: true });
    await clock.advance(1000);
    expect(accept("INC-205")).toEqual({ ok: true });
    expect([phaseOf("INC-204"), phaseOf("INC-205")]).toEqual(["undo_window", "undo_window"]);
    expect(service.board().incidents.map((open) => open.incidentId)).toEqual([
      "INC-204",
      "INC-205",
    ]);

    const release = ports.workshop.hold("retest");
    await clock.advance(2000);
    // INC-204 merged first; INC-205's fix was tested on the old main, so it goes back to re-test.
    expect(phaseOf("INC-204")).toBe("watching");
    expect(incident("INC-205").stage).toMatchObject({
      phase: "ready",
      fix: { status: "retesting", mergedBy: "INC-204" },
      notice: "Main moved before the merge · re-testing",
    });
    await clock.advance(5000);
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412]);

    release();
    await flush();
    await merge(harness, "INC-205");
    expect(phaseOf("INC-205")).toBe("watching");
    expect(ports.sourceControl.mergeCalls.map((pr) => pr.number)).toEqual([412, 413]);
  });

  it("re-tests instead of merging when someone else pushed to main", async () => {
    const harness = await openReady();
    const { ports, incident, logged } = harness;
    const release = ports.workshop.hold("retest");
    const pushed = ports.repository.pushToMain();
    await merge(harness, "INC-204");
    expect(ports.sourceControl.mergeCalls).toEqual([]);
    expect(incident("INC-204")).toMatchObject({
      main: { sha: pushed },
      stage: { phase: "ready", fix: { status: "retesting" } },
    });
    expect(harness.accept("INC-204")).toMatchObject({ message: "Re-testing on the new main" });
    expect(logged).toContain(`Main moved to ${pushed} before INC-204 merged; re-testing`);
    release();
    await flush();
    await merge(harness, "INC-204");
    expect(harness.phaseOf("INC-204")).toBe("watching");
  });

  it("returns to ready with the reason when the PR's branch moved after its tests", async () => {
    const harness = await openReady();
    harness.ports.sourceControl.pushOutsideAgent({ number: 412 });
    await merge(harness, "INC-204");
    expect(harness.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      notice: "PR changed after tests ran. Review it again.",
    });
    expect(harness.chat().filter((text) => text.includes("merged"))).toEqual([]);
  });

  it("closes the revert's PR when the fix merges, and both PRs on reject", async () => {
    const merged = await openReady({ blame: true });
    await merge(merged, "INC-204");
    expect(merged.ports.sourceControl.closeCalls).toEqual([
      {
        pullRequest: expect.objectContaining({ number: 413 }),
        note: "Closed by OnCall HUD: INC-204 merged PR #412 instead.",
      },
    ]);
    expect(merged.chat().at(-1)).toBe(
      "incidents: ✅ @om approved the fix for INC-204 (PR #412) via Even G2 — merged, watching errors for 5 min.\nhttps://github.com/acme/checkout-api/pull/412",
    );

    const rejected = await openReady({ blame: true });
    rejected.service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(rejected.ports.sourceControl.closeCalls.map((call) => call.pullRequest.number)).toEqual([
      412, 413,
    ]);
    expect(rejected.ports.incidentLog.needsHuman.map((entry) => entry.reason)).toEqual([
      "rejected",
    ]);
    expect(rejected.ports.workshop.released).toEqual(["INC-204"]);
    expect(rejected.service.board().recent).toEqual([
      {
        incidentId: "INC-204",
        service: "checkout-api",
        stage: { phase: "escalated", reason: "rejected", escalatedAt: T0 },
      },
    ]);
  });
});

describe("ACCEPT_MODE=ready", () => {
  async function readyMode(): Promise<Harness> {
    const repository = new FakeRepository();
    return openReady({
      repository,
      sourceControl: new FakeSourceControl(repository, { acceptMode: "ready" }),
    });
  }

  it("stays merging until a person merges the PR on GitHub, and watches from then", async () => {
    const harness = await readyMode();
    const { ports, clock, incident, chat } = harness;
    const before = ports.repository.main;
    await merge(harness, "INC-204");
    await clock.advance(MERGE_POLL_MS * 3);
    expect(harness.phaseOf("INC-204")).toBe("merging");
    expect(ports.repository.pullRequest(412)).toMatchObject({ state: "open", ready: true });
    expect(ports.repository.main).toBe(before);
    expect(chat().at(-1)).toBe(
      "incidents: 👀 @om accepted the fix for INC-204 via Even G2 — PR #412 is ready for review and waits for a merge on GitHub; the watch starts once it is merged.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(chat().some((text) => text.includes("merged, watching"))).toBe(false);

    const mergeSha = ports.sourceControl.mergeOnGitHub({ number: 412 });
    await clock.advance(MERGE_POLL_MS);
    expect(incident("INC-204").stage).toMatchObject({ phase: "watching", merged: { mergeSha } });
    expect(chat().at(-1)).toContain("merged, watching errors for 5 min");
  });

  it("returns to ready when the PR is closed on GitHub instead", async () => {
    const harness = await readyMode();
    await merge(harness, "INC-204");
    harness.ports.repository.close(412);
    await harness.clock.advance(MERGE_POLL_MS);
    expect(harness.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      notice: "PR #412 was closed on GitHub without a merge",
    });
  });

  it("goes on waiting after a restart, and watches once the PR is merged", async () => {
    const first = await readyMode();
    await merge(first, "INC-204");
    first.service.stop();
    const second = await setup({
      state: first.state,
      repository: first.ports.repository,
      sourceControl: first.ports.sourceControl,
      start: first.clock.now(),
    });
    await second.clock.advance(MERGE_POLL_MS);
    expect(second.phaseOf("INC-204")).toBe("merging");
    const mergeSha = second.ports.sourceControl.mergeOnGitHub({ number: 412 });
    await second.clock.advance(MERGE_POLL_MS);
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "watching",
      merged: { mergeSha },
    });
  });
});

describe("the watch after a merge", () => {
  it("resolves when no error came after the grace period, and only then posts and writes", async () => {
    const harness = await openReady();
    const { ports, clock, incident, chat } = harness;
    await merge(harness, "INC-204");
    const mergedAt = T0 + 3000;
    expect(incident("INC-204").stage).toMatchObject({
      phase: "watching",
      watchUntil: mergedAt + WATCH.ms,
      eventsSinceMerge: 0,
    });
    // An error before the merge is deployed shows on the card and does not count.
    ports.metrics.record(CHECKOUT.issueId, mergedAt + 10_000);
    await clock.advance(15_000);
    expect(incident("INC-204").stage).toMatchObject({ phase: "watching", eventsSinceMerge: 1 });

    await clock.advance(WATCH.ms - 15_000 - 1);
    expect(harness.phaseOf("INC-204")).toBe("watching");
    expect(ports.incidentLog.postMortems).toEqual([]);
    await clock.advance(1);
    expect(harness.phaseOf("INC-204")).toBe("resolved");
    expect(chat().at(-1)).toBe(
      "incidents+status: ✅ INC-204 resolved: no errors for 5 min after @om merged the fix (PR #412) via Even G2.\nhttps://github.com/acme/checkout-api/pull/412",
    );
    expect(ports.incidentLog.postMortems.map((entry) => entry.details)).toEqual([
      {
        mttrMs: 3000 + WATCH.ms,
        watchMs: WATCH.ms,
        rootCause: "Null cart.items in v2.14.3",
      },
    ]);
    expect(harness.service.board().recent[0]).toMatchObject({
      incidentId: "INC-204",
      stage: { phase: "resolved", resolvedAt: mergedAt + WATCH.ms },
    });
    expect(ports.workshop.released).toEqual(["INC-204"]);
  });

  it("offers a rollback when errors continue, and escalates once it is merged", async () => {
    const harness = await openReady();
    const { service, ports, clock, incident, chat } = harness;
    await merge(harness, "INC-204");
    const mergeSha = ports.repository.main;
    ports.metrics.record(CHECKOUT.issueId, T0 + 3000 + WATCH.graceMs + 1000, 3);
    await clock.advance(WATCH.graceMs + 5000);

    expect(incident("INC-204").stage).toMatchObject({
      phase: "regressed",
      eventsSinceMerge: 3,
      rollback: { status: "tested", proposal: { summary: `Revert ${mergeSha.slice(0, 7)}` } },
    });
    expect(ports.workshop.calls.at(-1)).toEqual({
      kind: "prepare",
      incidentId: "INC-204",
      detail: "rollback",
    });
    expect(chat().find((text) => text.includes("errors continued"))).toContain(
      "after PR #412 merged for INC-204 (3 since the merge)",
    );
    expect(harness.accept("INC-204", "fix")).toMatchObject({ message: "Already accepted" });

    await merge(harness, "INC-204", "rollback");
    expect(service.board().recent[0]).toMatchObject({
      incidentId: "INC-204",
      stage: {
        phase: "escalated",
        reason: "rolled_back",
        merged: { mergeSha },
        rollback: { kind: "rollback", proposal: { pullRequest: { number: 413 } } },
      },
    });
    expect(ports.incidentLog.needsHuman.map((entry) => entry.reason)).toEqual(["rolled_back"]);
    expect(ports.sourceControl.closeCalls).toEqual([]);
    expect(chat().at(-1)).toMatch(/^incidents: ↩️ @om rolled back INC-204 via PR #413/);
  });

  it("shows Sentry's count of errors since the merge, counting an event its alert also reported once", async () => {
    const harness = await openReady();
    const { service, ports, clock, incident } = harness;
    await merge(harness, "INC-204");
    const mergedAt = T0 + 3000;
    ports.metrics.record(CHECKOUT.issueId, mergedAt + 10_000);
    await clock.advance(15_000);
    expect(incident("INC-204").stage).toMatchObject({ phase: "watching", eventsSinceMerge: 1 });
    // The poller and then the webhook report that same event.
    service.receiveAlert({ ...CHECKOUT, firstSeenAt: mergedAt + 10_000 });
    service.receiveAlert({ ...CHECKOUT, firstSeenAt: mergedAt + 10_000 });
    expect(incident("INC-204").stage).toMatchObject({ phase: "watching", eventsSinceMerge: 1 });

    // A new event after the grace period: the alert decides at once, before Sentry counts it.
    const later = mergedAt + WATCH.graceMs + 2000;
    service.receiveAlert({ ...CHECKOUT, firstSeenAt: later });
    expect(incident("INC-204").stage).toMatchObject({ phase: "regressed", eventsSinceMerge: 2 });
    ports.metrics.record(CHECKOUT.issueId, later);
    service.receiveAlert({ ...CHECKOUT, firstSeenAt: later });
    expect(incident("INC-204").stage).toMatchObject({ phase: "regressed", eventsSinceMerge: 2 });
  });

  it("keeps the merge and pages the backup when the engineer rejects the rollback", async () => {
    const harness = await openReady();
    await merge(harness, "INC-204");
    harness.service.receiveAlert({ ...CHECKOUT, firstSeenAt: T0 + 3000 + WATCH.graceMs });
    await flush();
    expect(harness.service.command({ type: "REJECT", incidentId: "INC-204" })).toEqual({
      ok: true,
    });
    await flush();
    expect(harness.service.board().recent[0]?.stage).toMatchObject({
      phase: "escalated",
      reason: "kept_after_regression",
    });
    expect(harness.ports.sourceControl.closeCalls.map((call) => call.pullRequest.number)).toEqual([
      413,
    ]);
  });
});

describe("a restart", () => {
  /** Stops the first server where the test left it and starts a second on the same state. */
  async function restart(first: Harness, options: Setup = {}): Promise<Harness> {
    first.service.stop();
    return setup({
      state: first.state,
      repository: first.ports.repository,
      sourceControl: first.ports.sourceControl,
      start: first.clock.now(),
      ...options,
    });
  }

  it("keeps a queued incident's place and queues a diagnosing one again from its opening", async () => {
    const first = await setup({ maxAgents: 1 });
    first.ports.workshop.hold("diagnose");
    first.service.receiveAlert(CHECKOUT);
    await first.clock.advance(1000);
    first.service.receiveAlert(INVENTORY);
    await flush();
    expect([first.phaseOf("INC-204"), first.phaseOf("INC-205")]).toEqual(["diagnosing", "queued"]);

    const second = await restart(first, { maxAgents: 1 });
    await flush();
    expect(second.phaseOf("INC-204")).toBe("ready");
    expect(second.phaseOf("INC-205")).toBe("ready");
    expect(second.ports.workshop.calls.map((call) => `${call.kind} ${call.incidentId}`)).toEqual([
      "diagnose INC-204",
      "diagnose INC-205",
    ]);
    expect(second.chat().filter((text) => text.includes("restarted"))).toEqual([
      "incidents: ♻️ OnCall HUD restarted; INC-204 continues (queued).",
      "incidents: ♻️ OnCall HUD restarted; INC-205 continues (queued).",
    ]);
  });

  it("drops a revision in progress and keeps the version on the PR", async () => {
    const first = await openReady();
    first.ports.workshop.hold("revise");
    first.service.command({ type: "TWEAK_TEXT", incidentId: "INC-204", instruction: "Log it" });
    await flush();
    const second = await restart(first);
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      fix: { status: "tested", proposal: { summary: "Guard empty cart -> return 400" } },
      notice: RESTART_NOTICES.revisionLost,
    });
    expect(second.accept("INC-204")).toEqual({ ok: true });
  });

  it("reopens the stage before an accept instead of merging", async () => {
    const first = await openReady();
    first.accept("INC-204");
    const second = await restart(first);
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      notice: RESTART_NOTICES.acceptLost,
    });
    await second.clock.advance(10_000);
    expect(second.ports.sourceControl.mergeCalls).toEqual([]);
  });

  it.each([
    ["had merged the PR before it stopped", true],
    ["had not merged the PR yet", false],
  ])("finishes a merge in progress when GitHub %s", async (_name, alreadyMerged) => {
    const first = await openReady();
    first.accept("INC-204");
    first.service.stop();
    // The server stopped with the incident merging, as its last transition left it.
    const stored = first.state.load();
    const merging = stored.incidents.map((open) => {
      const moved = transition(open, { type: "undo_window_elapsed" });
      if (!moved.ok) throw new Error("not in the undo window");
      return moved.incident;
    });
    first.state.save({ ...stored, incidents: merging });
    const proposal = merging[0]?.stage.phase === "merging" ? merging[0].stage.accepted : undefined;
    const pullRequest =
      proposal?.kind === "fix" && proposal.before.fix
        ? proposal.before.fix.proposal.pullRequest
        : undefined;
    if (!pullRequest) throw new Error("no accepted fix");
    if (alreadyMerged)
      await first.ports.sourceControl.mergePullRequest(pullRequest, "Approved on OnCall HUD.");

    const second = await restart(first);
    await flush();
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "watching",
      merged: { mergeSha: second.ports.repository.main },
    });
    expect(second.ports.sourceControl.mergeCalls).toHaveLength(1);
  });

  it("watches on to the end it had and resolves at once when that time passed while down", async () => {
    const first = await openReady();
    await merge(first, "INC-204");
    first.service.stop();
    const second = await setup({
      state: first.state,
      repository: first.ports.repository,
      start: first.clock.now() + WATCH.ms,
    });
    await flush();
    expect(second.phaseOf("INC-204")).toBe("resolved");
  });

  it("prepares the rollback of a regressed incident again", async () => {
    const first = await openReady();
    await merge(first, "INC-204");
    first.ports.workshop.hold("prepare");
    first.service.receiveAlert({ ...CHECKOUT, firstSeenAt: T0 + 3000 + WATCH.graceMs });
    await flush();
    const second = await restart(first);
    await flush();
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "regressed",
      rollback: { status: "tested" },
    });
  });

  it("re-tests what was tested on a main someone pushed past while it was down", async () => {
    const first = await openReady();
    first.service.stop();
    const pushed = first.ports.repository.pushToMain();
    const second = await restart(first);
    await flush();
    expect(second.ports.workshop.count("retest")).toBe(1);
    expect(second.incident("INC-204")).toMatchObject({
      main: { sha: pushed },
      stage: { fix: { status: "tested", proposal: { testedOn: pushed } } },
    });
  });

  /** The server stops right after this kind of workshop call pushed, before it saves the result. */
  function stopAfter(harness: Harness, kind: "diagnose" | "revise" | "prepare" | "retest") {
    const workshop = harness.ports.workshop;
    const stopping = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => {
      const original = call.bind(workshop);
      return async (...args: A): Promise<R> => {
        const result = await original(...args);
        harness.service.stop();
        return result;
      };
    };
    if (kind === "diagnose") workshop.diagnose = stopping(workshop.diagnose);
    if (kind === "revise") workshop.revise = stopping(workshop.revise);
    if (kind === "prepare") workshop.prepare = stopping(workshop.prepare);
    if (kind === "retest") workshop.retest = stopping(workshop.retest);
  }

  it("takes up a revision it pushed but never saved, and merges it", async () => {
    const first = await openReady();
    stopAfter(first, "revise");
    first.service.command({
      type: "TWEAK_TEXT",
      incidentId: "INC-204",
      instruction: "Also log it",
    });
    await flush();
    const pushed = first.ports.repository.pullRequest(412)?.head;

    const second = await restart(first);
    await flush();
    expect(second.incident("INC-204").stage).toEqual({
      phase: "ready",
      rootCause: "Null cart.items in v2.14.3",
      fix: {
        status: "tested",
        proposal: expect.objectContaining({
          summary: "Log it",
          pullRequest: expect.objectContaining({ number: 412, headSha: pushed }),
          appliedTweaks: [{ instruction: "Also log it", via: "text", appliedAt: T0 }],
        }),
      },
    });
    expect(second.ports.workshop.count("revise")).toBe(0);
    await merge(second, "INC-204");
    expect(second.phaseOf("INC-204")).toBe("watching");
    expect(second.ports.sourceControl.mergeCalls.at(-1)?.headSha).toBe(pushed);
  });

  it("takes up a re-test it pushed but never saved instead of refusing every accept", async () => {
    const first = await openReady();
    stopAfter(first, "retest");
    const pushedMain = first.ports.repository.pushToMain();
    await merge(first, "INC-204");
    expect(first.ports.workshop.count("retest")).toBe(1);

    const second = await restart(first);
    await flush();
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      fix: {
        status: "tested",
        proposal: {
          testedOn: pushedMain,
          pullRequest: { headSha: second.ports.repository.pullRequest(412)?.head },
        },
      },
    });
    expect(second.ports.workshop.count("retest")).toBe(0);
    await merge(second, "INC-204");
    expect(second.phaseOf("INC-204")).toBe("watching");
  });

  it("never takes up a commit someone else pushed on top, and refuses to merge it", async () => {
    const first = await openReady();
    stopAfter(first, "revise");
    first.service.command({
      type: "TWEAK_TEXT",
      incidentId: "INC-204",
      instruction: "Also log it",
    });
    await flush();
    const theirs = first.ports.sourceControl.pushOutsideAgent({ number: 412 });

    const second = await restart(first);
    await flush();
    expect(second.incident("INC-204").stage).toMatchObject({
      fix: { status: "tested", proposal: { summary: "Guard empty cart -> return 400" } },
      notice: RESTART_NOTICES.revisionLost,
    });
    await merge(second, "INC-204");
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      notice: "PR changed after tests ran. Review it again.",
    });
    expect(second.ports.repository.pullRequest(412)).toMatchObject({ state: "open", head: theirs });
  });

  it("shows the version it pushed when GitHub refuses the accept because of it", async () => {
    const first = await openReady();
    stopAfter(first, "revise");
    first.service.command({
      type: "TWEAK_TEXT",
      incidentId: "INC-204",
      instruction: "Also log it",
    });
    await flush();
    const pushed = first.ports.repository.pullRequest(412)?.head;
    // GitHub cannot be reached while the server starts, so the push is not taken up then.
    const read = first.ports.sourceControl.pullRequestHead.bind(first.ports.sourceControl);
    first.ports.sourceControl.pullRequestHead = async () => {
      throw new Error("Could not reach GitHub");
    };
    const second = await restart(first);
    first.ports.sourceControl.pullRequestHead = read;
    expect(second.incident("INC-204").stage).toMatchObject({
      fix: { proposal: { summary: "Guard empty cart -> return 400" } },
    });

    await merge(second, "INC-204");
    expect(second.incident("INC-204").stage).toMatchObject({
      phase: "ready",
      fix: { status: "tested", proposal: { summary: "Log it", pullRequest: { headSha: pushed } } },
      notice: "PR got a tested update. Review it again.",
    });
    expect(second.ports.repository.pullRequest(412)?.state).toBe("open");
    await merge(second, "INC-204");
    expect(second.phaseOf("INC-204")).toBe("watching");
  });

  it("closes the Draft PR of a diagnosis cut off before its result was saved, and opens one more", async () => {
    const first = await setup();
    stopAfter(first, "diagnose");
    first.service.receiveAlert(CHECKOUT);
    await flush();
    expect(first.ports.repository.openPullRequests().map((pull) => pull.number)).toEqual([412]);

    const second = await restart(first);
    await flush();
    const { repository, sourceControl } = second.ports;
    expect(sourceControl.closeCalls).toEqual([
      {
        pullRequest: { number: 412 },
        note: "Closed by OnCall HUD: an interrupted run for INC-204 left this PR; another run took its place.",
      },
    ]);
    expect(repository.openPullRequests().map((pull) => pull.number)).toEqual([413]);
    expect(second.incident("INC-204").stage).toMatchObject({
      fix: { proposal: { pullRequest: { number: 413 } } },
    });
  });

  it("keeps one revert PR when its preparing was cut off, and closes every PR and branch on reject", async () => {
    const first = await setup({ blame: true });
    stopAfter(first, "prepare");
    first.service.receiveAlert(CHECKOUT);
    await flush();
    expect(first.ports.repository.openPullRequests().map((pull) => pull.number)).toEqual([
      412, 413,
    ]);

    const second = await restart(first, { blame: true });
    await flush();
    const { repository } = second.ports;
    expect(repository.openPullRequests().map((pull) => pull.number)).toEqual([412, 414]);
    expect(second.incident("INC-204").stage).toMatchObject({
      fix: { proposal: { pullRequest: { number: 412 } } },
      revert: { status: "tested", proposal: { pullRequest: { number: 414 } } },
    });

    second.service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(repository.openPullRequests()).toEqual([]);
    expect(repository.branches()).toEqual([]);
    expect(second.state.load().branches).toEqual([]);
  });

  it("closes on the default repository a branch that an older state file recorded without one", async () => {
    const first = await openReady();
    first.ports.sourceControl.discardBranch = async () => {
      throw new Error("Could not reach GitHub");
    };
    first.service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    const saved = first.state.load();
    expect(saved.branches.map((record) => record.repository)).toEqual([REPOSITORY]);
    first.state.save({
      ...saved,
      branches: saved.branches.map(({ repository: _repository, ...record }) => record),
    });

    const second = await restart(first, {
      sourceControl: new FakeSourceControl(first.ports.repository),
    });
    await flush();
    expect(second.ports.repository.openPullRequests()).toEqual([]);
    expect(second.state.load().branches).toEqual([]);
  });

  it("finishes closing a rejected incident's PRs at the next start when GitHub failed", async () => {
    const first = await openReady({ blame: true });
    const discard = first.ports.sourceControl.discardBranch.bind(first.ports.sourceControl);
    first.ports.sourceControl.discardBranch = async () => {
      throw new Error("Could not reach GitHub");
    };
    first.service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(first.ports.repository.openPullRequests()).toHaveLength(2);
    first.ports.sourceControl.discardBranch = discard;

    const second = await restart(first, { blame: true });
    await flush();
    expect(second.ports.repository.openPullRequests()).toEqual([]);
    expect(second.ports.repository.branches()).toEqual([]);
    expect(second.ports.sourceControl.closeCalls.map((call) => call.note)).toEqual([
      "Closed by OnCall HUD: INC-204 is closed.",
      "Closed by OnCall HUD: INC-204 is closed.",
    ]);
    expect(second.state.load().branches).toEqual([]);
  });

  it("searches the runbook again when the search did not finish before the stop", async () => {
    const first = await setup();
    first.ports.runbooks.search = () => new Promise(() => {});
    first.service.receiveAlert(CHECKOUT);
    await flush();
    expect(first.phaseOf("INC-204")).toBe("diagnosing");

    const second = await restart(first);
    await flush();
    expect(second.ports.runbooks.queries).toHaveLength(1);
    expect(second.state.load().incidents[0]?.runbook?.title).toBe("Checkout Crash Triage");
    // The runbook is the agent's reference: the board the lens gets leaves it out.
    expect(second.incident("INC-204").runbook).toBeUndefined();
    expect(second.phaseOf("INC-204")).toBe("ready");
  });

  it("closes a rejected incident's PRs while it runs, once GitHub answers again", async () => {
    const { service, ports, clock, state, logged } = await openReady({ blame: true });
    const discard = ports.sourceControl.discardBranch.bind(ports.sourceControl);
    let failures = 0;
    ports.sourceControl.discardBranch = async (branch, note) => {
      // GitHub drops the first two attempts at each branch, as a reused connection can.
      if (failures++ < 4) throw new Error("Could not reach GitHub: fetch failed");
      return discard(branch, note);
    };
    service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(ports.repository.openPullRequests()).toHaveLength(2);

    await clock.advance(RETRY_FIRST_MS);
    expect(ports.repository.openPullRequests()).toHaveLength(2);
    await clock.advance(2 * RETRY_FIRST_MS);
    expect(ports.repository.openPullRequests()).toEqual([]);
    expect(ports.repository.branches()).toEqual([]);
    expect(state.load().branches).toEqual([]);
    expect(logged.filter((line) => line.startsWith("Closing "))).toEqual([
      "Closing fix/inc-204-null-cart-guard failed for INC-204; retrying in 5 s",
      "Closing revert/inc-204-3f2a1c9 failed for INC-204; retrying in 5 s",
      "Closing fix/inc-204-null-cart-guard failed for INC-204; retrying in 10 s",
      "Closing revert/inc-204-3f2a1c9 failed for INC-204; retrying in 10 s",
    ]);
  });

  it("pages the backup while it runs once Slack answers again", async () => {
    const { service, ports, clock, state } = await openReady();
    await flush();
    const [channel] = ports.chat;
    if (!channel) throw new Error("no chat channel");
    const post = channel.post.bind(channel);
    channel.post = async () => {
      throw new Error("Slack is down");
    };
    service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(state.load().owed.map((effect) => effect.kind)).toEqual(["chat"]);

    channel.post = post;
    await clock.advance(RETRY_FIRST_MS);
    expect(channel.posts.at(-1)).toEqual(
      expect.objectContaining({
        threadRef: "fake-chat-1",
        text: "❌ @om rejected the AI proposals for INC-204 — paging @maya for manual triage.",
      }),
    );
    expect(state.load().owed).toEqual([]);
  });

  it("pages the backup at the next start when Slack failed as the incident closed", async () => {
    const first = await openReady();
    await flush();
    for (const channel of first.ports.chat) {
      channel.post = async () => {
        throw new Error("Slack is down");
      };
    }
    first.service.command({ type: "REJECT", incidentId: "INC-204" });
    await flush();
    expect(first.state.load().owed.map((effect) => effect.kind)).toEqual(["chat"]);

    const second = await restart(first);
    await flush();
    expect(second.ports.chat[0]?.posts).toEqual([
      expect.objectContaining({
        threadRef: "fake-chat-1",
        text: "❌ @om rejected the AI proposals for INC-204 — paging @maya for manual triage.",
      }),
    ]);
    expect(second.state.load().owed).toEqual([]);
  });

  it("writes the post-mortem at the next start when Notion failed as the watch ended", async () => {
    const first = await openReady();
    await merge(first, "INC-204");
    first.ports.incidentLog.writePostMortem = async () => {
      throw new Error("Notion is down");
    };
    await first.clock.advance(WATCH.ms);
    expect(first.phaseOf("INC-204")).toBe("resolved");

    const second = await restart(first);
    await flush();
    expect(second.ports.incidentLog.postMortems.map((written) => written.details)).toEqual([
      { mttrMs: 3000 + WATCH.ms, watchMs: WATCH.ms, rootCause: "Null cart.items in v2.14.3" },
    ]);
    expect(second.state.load().owed).toEqual([]);
  });

  it("names the closed incident a repeat came from after a restart", async () => {
    const first = await openReady();
    first.service.command({ type: "REJECT", incidentId: "INC-204" });
    const second = await restart(first);
    expect(second.service.receiveAlert(CHECKOUT)).toEqual({
      incidentId: "INC-205",
      outcome: "opened",
    });
    expect(second.incident("INC-205").previousIncidentId).toBe("INC-204");
  });

  it("writes the root cause into a post-mortem when the watch ends after a restart", async () => {
    const first = await openReady();
    await merge(first, "INC-204");
    const second = await restart(first);
    await second.clock.advance(WATCH.ms);
    expect(second.phaseOf("INC-204")).toBe("resolved");
    expect(second.ports.incidentLog.postMortems[0]?.details.rootCause).toBe(
      "Null cart.items in v2.14.3",
    );
  });

  it("continues the incident's own chat thread after a restart", async () => {
    const first = await openReady();
    await flush();
    const triage = first.ports.chat[0]?.posts[0];
    expect(triage?.threadRef).toBeUndefined();
    const second = await restart(first);
    await flush();
    expect(second.ports.chat[0]?.posts).toEqual([
      {
        audience: "incidents",
        text: "♻️ OnCall HUD restarted; INC-204 continues (ready).",
        threadRef: "fake-chat-1",
      },
    ]);
    await merge(second, "INC-204");
    await flush();
    expect(second.ports.chat[0]?.posts.at(-1)?.threadRef).toBe("fake-chat-1");
  });

  it("starts a new thread after a restart when the incident's first post failed", async () => {
    const first = await setup();
    for (const channel of first.ports.chat) {
      channel.post = async () => {
        throw new Error("Slack is down");
      };
    }
    first.service.receiveAlert(CHECKOUT);
    await flush();
    const second = await restart(first);
    await flush();
    expect(second.ports.chat[0]?.posts[0]).toEqual({
      audience: "incidents",
      text: "♻️ OnCall HUD restarted; INC-204 · checkout-api continues in this thread (ready).\nhttps://none-w04.sentry.io/issues/7867363950/",
    });
  });
});

describe("a restart in fake mode", () => {
  it("finds the fake repository as it left it, so nothing re-tests and PR numbers go on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-fake-restart-"));
    try {
      const stateFile = join(dir, "state.json");
      const boot = (start = T0) => {
        const repository = new FakeRepository("acme/checkout-api", {
          file: fakeRepositoryFile(stateFile),
        });
        return setup({
          state: new FileStateStore(stateFile, () => {}),
          repository,
          sourceControl: new FakeSourceControl(repository),
          blame: true,
          start,
        });
      };
      const first = await boot();
      first.service.receiveAlert(CHECKOUT);
      await flush();
      await merge(first, "INC-204");
      first.service.receiveAlert(INVENTORY);
      await flush();
      expect(first.incident("INC-205").stage).toMatchObject({ fix: { status: "tested" } });
      first.service.stop();

      const second = await boot(first.clock.now());
      await flush();
      expect(second.ports.workshop.count("retest")).toBe(0);
      expect(second.ports.repository.main).toBe(first.ports.repository.main);
      expect(second.ports.repository.openPullRequests().map((pull) => pull.number)).toEqual([
        414, 415,
      ]);
      expect(second.accept("INC-205")).toEqual({ ok: true });
      await second.clock.advance(3000);
      expect(second.phaseOf("INC-205")).toBe("watching");
      second.service.receiveAlert(otherCrash("7867364200", "restock"));
      await flush();
      expect(second.incident("INC-206").stage).toMatchObject({
        fix: { proposal: { pullRequest: { number: 416 } } },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a state file from before version 3", () => {
  it("keeps the counter and the open incidents, which continue to their end", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncall-state-v2-"));
    try {
      const path = join(dir, "state.json");
      const first = await setup({ state: new FileStateStore(path, () => {}) });
      first.service.receiveAlert(CHECKOUT);
      first.service.receiveAlert(INVENTORY);
      await flush();
      first.service.stop();
      const {
        notes: _n,
        closedIssues: _c,
        branches: _b,
        owed: _o,
        ...rest
      } = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path, JSON.stringify({ ...rest, version: 2 }));

      const second = await setup({
        state: new FileStateStore(path, () => {}),
        repository: first.ports.repository,
        sourceControl: first.ports.sourceControl,
      });
      expect(
        second.service
          .board()
          .incidents.map((open) => open.incidentId)
          .sort(),
      ).toEqual(["INC-204", "INC-205"]);
      expect(second.service.receiveAlert(otherCrash("7867364200", "restock")).incidentId).toBe(
        "INC-206",
      );
      await merge(second, "INC-204");
      await second.clock.advance(WATCH.ms);
      expect(second.ports.incidentLog.postMortems[0]?.details.rootCause).toBe(
        "Null cart.items in v2.14.3",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("voice tweak", () => {
  const voice = (incidentId = "INC-204") => ({
    type: "VOICE_TWEAK" as const,
    incidentId,
    take: 1,
    sampleRate: 16000 as const,
    pcmBase64: "AAAAAAAA",
  });

  it("answers with the words and revises nothing until they come back confirmed", async () => {
    const { service, ports, incident } = await openReady();
    ports.workshop.hold("revise");
    expect(await service.voiceTweak(voice())).toEqual({
      ok: true,
      transcript: "Also log a warning before returning 400",
    });
    expect(incident("INC-204").stage).toMatchObject({ phase: "ready", fix: { status: "tested" } });
    expect(ports.workshop.count("revise")).toBe(0);
    expect(
      service.command({
        type: "TWEAK_TEXT",
        incidentId: "INC-204",
        instruction: "Also log a warning before returning 400",
        via: "voice",
      }),
    ).toEqual({ ok: true });
    expect(incident("INC-204").stage).toMatchObject({
      fix: {
        status: "revising",
        instruction: "Also log a warning before returning 400",
        via: "voice",
      },
    });
  });

  it("is refused while diagnosing without calling the transcriber", async () => {
    const { service, ports } = await setup();
    ports.workshop.hold("diagnose");
    service.receiveAlert(CHECKOUT);
    expect(await service.voiceTweak(voice())).toEqual({
      ok: false,
      code: "illegal_command",
      message: "Claude is still diagnosing. Wait for the fix card.",
      incidentId: "INC-204",
    });
    expect(ports.transcriber.calls).toEqual([]);
  });

  it("changes nothing when the fix was accepted before the transcript arrived", async () => {
    const { service, ports, phaseOf, accept } = await openReady();
    let hear: (text: string) => void = () => {};
    ports.transcriber.transcribe = () =>
      new Promise((resolve) => {
        hear = resolve;
      });
    const pending = service.voiceTweak(voice());
    accept("INC-204");
    hear("Also log a warning before returning 400");
    expect(await pending).toEqual({
      ok: false,
      code: "illegal_command",
      message: "About to merge. Undo first to change it.",
      incidentId: "INC-204",
    });
    expect(phaseOf("INC-204")).toBe("undo_window");
    expect(ports.workshop.count("revise")).toBe(0);
  });

  it.each([
    ["an empty transcript", ""],
    ["one word of noise", "Um."],
  ])("answers %s with the human message and leaves the fix alone", async (_name, heard) => {
    const { service, ports } = await openReady();
    ports.transcriber.transcribe = async () => heard;
    expect(await service.voiceTweak(voice())).toEqual({
      ok: false,
      code: "not_understood",
      message: "Didn't catch that. Hold and speak again.",
      incidentId: "INC-204",
    });
    expect(ports.workshop.count("revise")).toBe(0);
  });
});
