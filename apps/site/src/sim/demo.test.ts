// The simulation driven through its public API only, with fake timers: whole stories from a
// crash to the end of the incident, asserted on what the lens shows and on the activity feed.
// It runs on Node's own modules; scripts/sim-check.mjs runs story (a) in a real browser.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState as serverEmptyState } from "../../../server/src/state";
import { createDemo, type Demo, type RingInput } from "./index";
import { sha1Hex } from "./shims/node-crypto";
import { emptyState as shimEmptyState } from "./shims/server-state";

const START = new Date("2026-11-29T10:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

function lens(demo: Demo): string {
  return demo
    .getSnapshot()
    .page.containers.flatMap((c) => (c.kind === "text" ? [c.content] : []))
    .join("\n");
}

const screen = (demo: Demo) => demo.getSnapshot().screen;
const titles = (demo: Demo) => demo.getSnapshot().activity.map((event) => event.title);

/** Lets time pass in 100 ms steps until `done`, failing with the lens if it never is. */
async function until(demo: Demo, what: string, done: () => boolean, maxMs = 60_000) {
  for (let waited = 0; !done(); waited += 100) {
    if (waited >= maxMs) {
      throw new Error(`never: ${what}\n[${screen(demo)}]\n${lens(demo)}`);
    }
    await vi.advanceTimersByTimeAsync(100);
  }
}

async function press(demo: Demo, ...inputs: RingInput[]) {
  for (const input of inputs) {
    demo.input(input);
    await vi.advanceTimersByTimeAsync(50);
  }
}

/** A hold of the ring for `ms`, released. */
async function hold(demo: Demo, ms: number) {
  demo.input("hold_start");
  await vi.advanceTimersByTimeAsync(ms);
  demo.input("hold_end");
  await vi.advanceTimersByTimeAsync(50);
}

function started(): Demo {
  const demo = createDemo();
  demo.subscribe(() => {});
  return demo;
}

async function toCockpit(demo: Demo, crash = "checkout") {
  demo.crash(crash);
  await until(demo, "the cockpit", () => screen(demo) === "cockpit");
}

describe("story a: a crash to a resolved incident", () => {
  it("diagnoses, takes a voice tweak, merges after a 2 s hold, watches and resolves", async () => {
    const demo = started();
    await vi.advanceTimersByTimeAsync(10);
    expect(demo.getSnapshot().connection).toBe("online");
    expect(screen(demo)).toBe("standby");

    demo.crash("checkout");
    await vi.advanceTimersByTimeAsync(10);
    expect(screen(demo)).toBe("diagnosing");
    expect(lens(demo)).toContain("SENTRY ALERT · checkout-api");
    expect(lens(demo)).toContain("Pulled stack trace (checkout.ts:84)");
    expect(demo.getSnapshot().incidents).toEqual([
      expect.objectContaining({ incidentId: "INC-204", phase: "diagnosing", open: true }),
    ]);
    expect(titles(demo).slice(0, 3)).toEqual([
      "checkout-api crashed on POST /checkout",
      "Sentry alert: TypeError: Cannot read properties of undefined (reading 'price')",
      "Opened INC-204 for checkout-api",
    ]);

    await until(demo, "the cockpit", () => screen(demo) === "cockpit");
    expect(lens(demo)).toContain("Null cart.items in v2.14.3");
    expect(lens(demo)).toContain("Fix #412 · 18/18 √");
    expect(lens(demo)).toMatch(/FIX\s+REVERT\s+REJECT/);
    await until(demo, "the revert's PR", () => titles(demo).some((t) => t.includes("PR #413")));

    // A voice tweak: hold, speak, release; the lens reads back what it heard.
    demo.setTranscript("Also log the cart id before returning 400");
    demo.input("hold_start");
    await vi.advanceTimersByTimeAsync(1500);
    expect(screen(demo)).toBe("voice");
    expect(demo.getSnapshot().micOpen).toBe(true);
    expect(lens(demo)).toContain("Listening");
    const meter = lens(demo);
    await vi.advanceTimersByTimeAsync(300);
    expect(lens(demo)).not.toBe(meter);
    demo.input("hold_end");
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().micOpen).toBe(false);
    expect(lens(demo)).toContain('"Also log the cart id before returning 400"');
    expect(lens(demo)).toContain("TAP send");
    expect(titles(demo)).not.toContain(
      'Claude is revising the fix: "Also log the cart id before returning 400"',
    );

    await press(demo, "tap");
    expect(screen(demo)).toBe("cockpit");
    expect(lens(demo)).toContain("revising");
    await until(demo, "the revised fix", () => lens(demo).includes("19/19 √"));
    expect(lens(demo)).toContain("Log the cart id");
    expect(titles(demo)).toEqual(
      expect.arrayContaining([
        "Sent a 1.8 s recording from the microphone",
        'Transcribed the recording: "Also log the cart id before returning 400"',
        'Confirmed the voice tweak: "Also log the cart id before returning 400"',
        'Claude is revising the fix: "Also log the cart id before returning 400"',
        "Pushed the revised fix to PR #412: Log the cart id before returning 400",
      ]),
    );

    // The confirm, the diff, and back.
    await press(demo, "tap");
    expect(screen(demo)).toBe("accept_confirm");
    expect(lens(demo)).toContain("Merge PR #412 · npm test 19/19 √");
    await press(demo, "double_tap");
    expect(screen(demo)).toBe("pr_detail");
    expect(lens(demo)).toContain('console.warn("Also log the cart id');
    await press(demo, "tap");
    expect(screen(demo)).toBe("accept_confirm");

    // A release after 1 s merges nothing; the full 2 s hold does.
    await hold(demo, 1000);
    expect(screen(demo)).toBe("accept_confirm");
    expect(titles(demo).some((t) => t.startsWith("Accepted"))).toBe(false);
    demo.input("hold_start");
    await vi.advanceTimersByTimeAsync(1000);
    expect(screen(demo)).toBe("accept_confirm");
    await vi.advanceTimersByTimeAsync(1050);
    demo.input("hold_end");
    await vi.advanceTimersByTimeAsync(50);
    expect(screen(demo)).toBe("undo");
    expect(lens(demo)).toContain("Merging PR #412 in");
    expect(titles(demo)).toContain("Accepted the fix (PR #412) with a 2 s hold");

    await until(demo, "the merge", () => screen(demo) === "merging" || screen(demo) === "watching");
    await until(demo, "the watch", () => screen(demo) === "watching");
    expect(demo.getSnapshot().canRegress).toBe(true);
    expect(lens(demo)).toContain("No errors since the merge");
    const merge = demo.getSnapshot().activity.find((e) => e.title.startsWith("Squash-merged"));
    expect(merge?.title).toBe("Squash-merged PR #412 into main");
    expect(merge?.detail).toContain(
      "Commit message: Approved on OnCall HUD from Demo G2 (device demo-g2).",
    );
    expect(titles(demo)).toContain("Closed PR #413 and deleted revert/inc-204-3f2a1c9");

    await until(demo, "resolved", () => screen(demo) === "resolved");
    expect(lens(demo)).toContain("RESOLVED · INC-204");
    expect(demo.getSnapshot().canRegress).toBe(false);
    expect(demo.getSnapshot().incidents).toEqual([
      expect.objectContaining({ incidentId: "INC-204", phase: "resolved", open: false }),
    ]);
    await until(demo, "the post-mortem", () =>
      titles(demo).includes("Wrote the post-mortem for INC-204 in Notion"),
    );
    const postMortem = demo
      .getSnapshot()
      .activity.find((e) => e.title === "Wrote the post-mortem for INC-204 in Notion");
    expect(postMortem?.detail).toContain("Root cause");
    expect(titles(demo)).toContain("INC-204 resolved: no errors for 10 s after the merge");

    await press(demo, "tap");
    expect(screen(demo)).toBe("standby");
    expect(lens(demo)).toContain("all clear");

    const sources = new Set(demo.getSnapshot().activity.map((e) => e.source));
    expect([...sources].sort()).toEqual(
      ["agent", "app", "github", "glasses", "notion", "sentry", "server", "slack"].sort(),
    );
    const diff = demo
      .getSnapshot()
      .activity.find((e) => e.title.startsWith("Opened draft PR #412"));
    expect(diff).toMatchObject({ source: "github", incidentId: "INC-204", code: true });
    expect(diff?.detail).toContain("branch fix/inc-204-null-cart-guard");
    expect(diff?.detail).toContain("+  if (cart.items.length === 0) {");
    demo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("story b: errors after the merge", () => {
  it("regresses and the rollback is accepted", async () => {
    const demo = started();
    await toCockpit(demo);
    await press(demo, "tap");
    await hold(demo, 2100);
    await until(demo, "the watch", () => screen(demo) === "watching");
    expect(demo.getSnapshot().canRegress).toBe(true);

    demo.errorsAfterMerge();
    await vi.advanceTimersByTimeAsync(50);
    expect(titles(demo)).toContain("checkout-api is still crashing on POST /checkout");
    await until(demo, "the regression", () => screen(demo) === "regressed");
    expect(demo.getSnapshot().canRegress).toBe(false);
    expect(lens(demo)).toContain("ERRORS BACK · INC-204");
    expect(titles(demo).some((t) => t.startsWith("Errors continued after the merge"))).toBe(true);
    await until(demo, "the rollback", () => lens(demo).includes("Rollback #414 · 17/17 √"));
    expect(lens(demo)).toMatch(/ROLLBACK\s+KEEP/);

    await press(demo, "tap");
    expect(screen(demo)).toBe("accept_confirm");
    expect(lens(demo)).toContain("CONFIRM ROLLBACK · PR #414");
    await hold(demo, 2100);
    expect(screen(demo)).toBe("undo");
    expect(lens(demo)).toContain("Rolling back via PR #414");
    await until(demo, "rolled back", () => screen(demo) === "rolled_back");
    expect(lens(demo)).toContain("PR #412 rolled back");
    expect(titles(demo)).toEqual(
      expect.arrayContaining([
        "Accepted the rollback (PR #414) with a 2 s hold",
        "Squash-merged PR #414 into main",
        "INC-204 escalated to the backup on-call: the merge was rolled back",
      ]),
    );
    expect(demo.getSnapshot().incidents[0]).toMatchObject({ phase: "escalated", open: false });
    demo.dispose();
  });
});

describe("story c: several incidents", () => {
  it("lists two services in the inbox, switches cards, joins a second issue and re-tests", async () => {
    const demo = started();
    await vi.advanceTimersByTimeAsync(10);
    demo.crash("checkout");
    demo.crash("inventory");
    await until(demo, "both ready", () =>
      demo.getSnapshot().incidents.every((i) => i.phase === "ready"),
    );
    expect(screen(demo)).toBe("cockpit");
    expect(lens(demo)).toContain("+1 NEW · inventory-api");

    await press(demo, "double_tap");
    expect(screen(demo)).toBe("inbox");
    expect(lens(demo)).toContain("INBOX · 2 OPEN · 2 NEED YOU");
    expect(lens(demo)).toMatch(/▶ P1 +INC-204 · checkout-api/);
    await press(demo, "scroll_down");
    expect(lens(demo)).toMatch(/▶ P1 +INC-205 · inventory-api/);
    await press(demo, "tap");
    expect(screen(demo)).toBe("cockpit");
    expect(lens(demo)).toContain("inventory-api · INC-205");
    expect(lens(demo)).toContain("Negative qty reaches");

    const crash = demo.crashes.find((c) => c.id === "checkout-preview");
    expect(crash?.note).toContain("joins the open checkout incident");
    demo.crash("checkout-preview");
    await vi.advanceTimersByTimeAsync(50);
    expect(titles(demo)).toContain(
      "The new issue joined INC-204: it was thrown in the same function of the same release",
    );
    expect(demo.getSnapshot().incidents.filter((i) => i.open)).toHaveLength(2);
    await press(demo, "double_tap");
    expect(lens(demo)).toContain("INC-204 · checkout-api ×2");

    // Merging the checkout fix moves main, so the inventory proposals re-test on it.
    await press(demo, "scroll_up", "tap", "tap");
    expect(lens(demo)).toContain("CONFIRM MERGE · PR #");
    await hold(demo, 2100);
    await until(demo, "the re-test", () =>
      titles(demo).some((t) => t.startsWith("Re-test passed; pushed the update to PR #")),
    );
    expect(titles(demo).some((t) => t.startsWith("Main moved: re-testing PR #"))).toBe(true);
    demo.dispose();
  });

  it("queues an incident while every agent is busy", async () => {
    const demo = createDemo({ maxAgents: 1 });
    demo.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(10);
    demo.crash("checkout");
    demo.crash("inventory");
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().incidents.map((i) => i.phase)).toEqual(["diagnosing", "queued"]);
    expect(titles(demo)).toContain("INC-205 waits in the queue: all 1 agents are busy");
    await until(demo, "the agent comes free", () =>
      titles(demo).includes("An agent came free for INC-205"),
    );
    demo.dispose();
  });
});

describe("story d: reject, the connection, reset", () => {
  it("rejects and escalates", async () => {
    const demo = started();
    await toCockpit(demo, "inventory");
    await press(demo, "scroll_down", "scroll_down");
    expect(lens(demo)).toMatch(/▶ REJECT/);
    await press(demo, "tap");
    expect(screen(demo)).toBe("reject_confirm");
    await press(demo, "tap");
    await until(demo, "escalated", () => screen(demo) === "escalated");
    expect(lens(demo)).toContain("Rejected · every PR closed");
    expect(titles(demo)).toEqual(
      expect.arrayContaining([
        "Rejected the proposals",
        "INC-204 escalated to the backup on-call: the proposals were rejected on the glasses",
        "Marked INC-204 as needing a person in the incident log",
      ]),
    );
    demo.dispose();
  });

  it("drops off and comes back, and a hint says nothing was sent meanwhile", async () => {
    const demo = started();
    await toCockpit(demo);
    demo.setOnline(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().connection).toBe("offline");
    expect(lens(demo)).toContain("WS ×");
    await press(demo, "tap");
    await hold(demo, 2100);
    expect(lens(demo)).toContain("Not live");
    expect(titles(demo).some((t) => t.startsWith("Accepted"))).toBe(false);

    // A board while offline never reaches the lens.
    demo.crash("inventory");
    await vi.advanceTimersByTimeAsync(100);
    expect(lens(demo)).not.toContain("+1");

    demo.setOnline(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().connection).toBe("online");
    expect(lens(demo)).toContain("WS √");
    expect(lens(demo)).toContain("+1 NEW");
    demo.dispose();
  });

  it("says when the microphone heard nothing", async () => {
    const demo = started();
    await toCockpit(demo);
    demo.setTranscript("");
    await hold(demo, 1200);
    await vi.advanceTimersByTimeAsync(50);
    expect(screen(demo)).toBe("cockpit");
    expect(lens(demo)).toContain("Didn't catch that");
    expect(titles(demo)).toContain("The transcription heard nothing");
    demo.dispose();
  });

  it("resets to a clean standby and leaves no timers on dispose", async () => {
    const demo = started();
    await toCockpit(demo);
    demo.reset();
    await vi.advanceTimersByTimeAsync(50);
    expect(screen(demo)).toBe("standby");
    expect(demo.getSnapshot()).toMatchObject({
      connection: "online",
      incidents: [],
      activity: [],
      canRegress: false,
    });
    demo.crash("checkout");
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().incidents[0]?.incidentId).toBe("INC-204");
    demo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the snapshot", () => {
  it("runs nothing until someone subscribes or acts", async () => {
    const demo = createDemo();
    const first = demo.getSnapshot();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(demo.getSnapshot()).toBe(first);
  });

  it("stays the same object while nothing visible changes, and notifies once per change", async () => {
    const demo = createDemo();
    let calls = 0;
    const unsubscribe = demo.subscribe(() => {
      calls += 1;
    });
    await toCockpit(demo);
    await until(demo, "the revert", () => lens(demo).includes("REVERT"));
    await vi.advanceTimersByTimeAsync(5_000);
    const settled = demo.getSnapshot();
    calls = 0;
    // The cockpit redraws only at the minute; nothing else is going on.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(demo.getSnapshot()).toBe(settled);
    expect(calls).toBe(0);
    await press(demo, "scroll_down");
    expect(demo.getSnapshot()).not.toBe(settled);
    expect(calls).toBe(1);
    unsubscribe();
    demo.dispose();
  });

  it("starts afresh after a dispose, as React StrictMode does", async () => {
    const demo = createDemo();
    const unsubscribe = demo.subscribe(() => {});
    demo.dispose();
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
    demo.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(50);
    expect(demo.getSnapshot().connection).toBe("online");
    demo.dispose();
  });
});

describe("the browser shims", () => {
  it("start from the server's own empty state", () => {
    expect(shimEmptyState()).toEqual(serverEmptyState());
  });

  it("hash the fakes' commits as node:crypto does", () => {
    for (const input of ["", "abc", "acme/checkout-api commit 1", "x".repeat(1000), "é ü 🚨"]) {
      expect(sha1Hex(new TextEncoder().encode(input))).toBe(
        createHash("sha1").update(input).digest("hex"),
      );
    }
  });
});
