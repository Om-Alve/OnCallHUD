import { readFileSync } from "node:fs";
import {
  type BoardMessage,
  GLASS_HEIGHT,
  GLASS_WIDTH,
  parseServerMessage,
  TEXT_CONTAINER_MAX_BYTES,
} from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { type Page, textContents } from "./page";
import { nextTickIn, reduce, render } from "./reduce";
import { SPARK } from "./screens/cockpit";
import type { AppEvent, AppState } from "./state";
import {
  board,
  closed,
  FIX,
  FIX_WITH_DETAIL,
  ISSUE,
  incident,
  LONG_RUNBOOK,
  NOW,
  OTHERS,
  onCard,
  PR_DETAIL,
  REVERT,
  SHA,
  STANDBY,
  SUSPECT,
  stages,
  stateWith,
} from "./test-fixtures";
import { textWidth } from "./text";
import { type Card, initialLens, type Lens } from "./view";

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const texts = (state: AppState) => textContents(render(state));
const textOf = (state: AppState, name: string) => {
  const c = render(state).containers.find((c) => c.name === name);
  return c?.kind === "text" ? c.content : "";
};

const closedLens = (recent: ReturnType<typeof closed>): Lens => ({
  focus: { phase: "closed", recent } as Card,
  inboxCursor: null,
  seen: new Set(),
});

const grouped = incident(stages.readyTwo, {
  issues: [...incident(stages.ready).issues, { ...ISSUE, issueId: "7867363999" }],
});

describe("the screens", () => {
  it("draws the cockpit with one proposal as before, with the inbox gesture", () => {
    expect(texts(onCard(board([incident(stages.ready)])))).toEqual([
      "[P1] checkout-api · INC-212",
      " ",
      "",
      "peak 42/min ▲ · 19:06–19:20",
      "Empty cart reaches\nfirstItemPromotion",
      "PR #41 · Tests 18/18 √\nGuard empty cart →\nreturn 400",
      "▶ ACCEPT             VOICE             REJECT             RUNBOOK",
      "HOLD speak · TAP open · 2×TAP inbox                  19:20   WS √",
    ]);
  });

  it("draws the cockpit with a fix and a revert, the count of the others in its title", () => {
    expect(texts(onCard(board([grouped, OTHERS.search])))).toEqual([
      "[P1] checkout-api · INC-212 · 2 errors                          +1 NEW",
      " ",
      "",
      "peak 42/min ▲ · 19:06–19:20",
      "Empty cart reaches\nfirstItemPromotion",
      "Fix #41 · 18/18 √\nGuard empty cart →\nreturn 400",
      "▶ FIX        REVERT        VOICE        REJECT        RUNBOOK",
      "HOLD speak · TAP open · 2×TAP inbox                  19:20   WS √",
    ]);
  });

  it("names an uncounted run's command on the confirm and cuts the command, not the result", () => {
    const uncounted = board([
      incident({
        ...stages.readyTwo,
        revert: {
          status: "tested",
          commit: SUSPECT,
          proposal: {
            ...REVERT,
            tests: { kind: "uncounted", command: "make check-everything --with-coverage" },
          },
        },
      }),
    ]);
    const state = onCard(uncounted, {
      open: "accept",
      cursor: "revert",
      proposal: "revert",
      headSha: SHA.revert,
      hold: { kind: "holding", since: NOW - 1400 },
    });
    expect(texts(state)).toEqual([
      "CONFIRM REVERT · PR #42 · checkout-api",
      " ",
      "",
      "GitHub\nSlack\nNotion",
      "Merge revert PR #42 · make check-e… passed √\nPost the revert to Slack\nWrite the INC-212 post-mortem after the watch",
      "██████████████▁▁▁▁▁▁",
      "Holding… 1.4 s of 2.0 s",
      "HOLD the ring 2 s to merge · TAP back                  19:20   WS √",
    ]);
    expect(textOf(onCard(uncounted, { open: "cockpit", cursor: "revert" }), "fix")).toBe(
      "Revert #42 · passed √\nRevert 3f2a1c9 Add\nfirst-item promotion",
    );
  });

  it("draws the inbox of the golden board in the order it came", () => {
    const golden = goldenBoard();
    expect(texts(stateWith(initialLens, golden, golden.serverTime))).toEqual([
      "INBOX · 6 OPEN · 2 NEED YOU                                 ▼ 3 below",
      " ",
      "",
      "▶ P1  INC-212 · checkout-api ×2                           Fix ready √\n" +
        "           Empty cart reaches firstItemPromotion             61/min",
      "     P1  INC-213 · billing-worker                            Fix + revert √\n" +
        "           Empty cart reaches firstItemPromotion         9/min ▲",
      "     P1  INC-210 · cart-api                                         Re-testing\n" +
        "           Empty cart reaches firstItemPromotion         9/min ▲",
      expect.stringMatching(/^SCROLL move · TAP open {2,}\d\d:\d\d {3}WS √$/),
    ]);
  });

  it("draws a regression with the rollback one confirm away", () => {
    expect(texts(onCard(board([incident(stages.regressed), OTHERS.search])))).toEqual([
      "[P1] ERRORS BACK · INC-212 · checkout-api              +1 NEW",
      " ",
      "",
      "peak 42/min ▲ · 19:06–19:20",
      "Errors after the\nmerge: 12",
      "Rollback #44 · 18/18 √\nRevert of PR #41 on main",
      "▶ ROLLBACK             KEEP",
      "TAP open · SCROLL move · 2×TAP inbox               19:20   WS √",
    ]);
    const preparing = onCard(
      board([incident({ ...stages.regressed, rollback: { status: "preparing" } })]),
    );
    expect(textOf(preparing, "fix")).toBe("Rollback · preparing…\nRevert of PR #41 on main");
    expect(textOf(preparing, "hint")).toMatch(/^▲ Still preparing and testing /);
  });

  it("draws the keep confirm", () => {
    const keep = onCard(board([incident(stages.regressed)]), {
      open: "reject",
      cursor: "reject",
      sent: false,
    });
    expect(texts(keep).slice(0, 5)).toEqual([
      "KEEP MERGE · PR #41 · checkout-api",
      " ",
      "",
      "GitHub\nPage\nNotion",
      "Keep PR #41 on main, close rollback #44\nThe backup on-call, for manual triage\nMark INC-212 escalated",
    ]);
  });

  it("draws a queued incident with the agents it waits for and its place in line", () => {
    const queued = onCard(
      board([OTHERS.search, incident(stages.queued, { incidentId: "INC-217" }), OTHERS.diagnosing]),
    );
    expect(texts(queued).slice(3)).toEqual([
      "○",
      "Waiting for a free agent\n1 of 2 agents busy: INC-215 checkout-api\nNext in line",
      "TimeoutError: query exceeded 5000 ms · GET /search",
      "INC-216 · opened 19:14 · peak 3/min ▲",
      "Nothing to do · 2×TAP inbox                                   19:20   WS √",
    ]);
    const second = stateWith(
      { focus: null, inboxCursor: "INC-217", seen: new Set() },
      queued.board,
    );
    const opened = reduce(second, { type: "tap" }, NOW).state;
    expect(textOf(opened, "steps").split("\n")[2]).toBe("2nd in line");
  });

  it("draws the watch with its countdown, and early errors as not counting", () => {
    expect(texts(onCard(board([incident(stages.watching)]))).slice(3, 6)).toEqual([
      "peak 42/min ▲ · 19:06–19:20",
      "Merged fix PR #41\nat 19:19",
      "4:00 left\nNo errors since the merge",
    ]);
    const early = onCard(board([incident({ ...stages.watching, eventsSinceMerge: 4 })]));
    expect(textOf(early, "fix")).toBe("4:00 left\n4 errors · not deployed yet?");
  });

  it("names the kind on the undo bar and what follows the merge", () => {
    const undo = onCard(
      board([
        incident({
          ...stages.undo_window,
          accepted: { kind: "revert", before: stages.readyTwo },
          undoDeadline: NOW + 2000,
        }),
      ]),
    );
    expect(texts(undo).slice(0, 6)).toEqual([
      "ACCEPTED · PR #42 · checkout-api",
      " ",
      "",
      "Merging revert PR #42 in 2…",
      "█████████████████▁▁▁▁▁▁▁▁▁",
      "PR #42 · Tests 17/17 √\nThen: close PR #41 · watch the error rate",
    ]);
    const rollback = onCard(
      board([
        incident({
          phase: "merging",
          accepted: { kind: "rollback", before: stages.regressed },
        }),
      ]),
    );
    expect(textOf(rollback, "headline")).toBe("▶ Rolling back via PR #44…");
  });

  it("draws every closed card from the stage the server sent", () => {
    const card = (stage: Parameters<typeof closed>[0]) =>
      texts(stateWith(closedLens(closed(stage)), board([]))).slice(0, 5);
    expect(card(stages.resolved)).toEqual([
      "RESOLVED · INC-212 · checkout-api",
      " ",
      "",
      "√ Fix PR #41 merged · no errors for 5 min\nResolved at 19:24",
      "Posted to Slack\nPost-mortem for INC-212 written to Notion",
    ]);
    expect(card(stages.rolledBack).slice(0, 1).concat(card(stages.rolledBack).slice(3))).toEqual([
      "ROLLED BACK · INC-212 · checkout-api",
      "× Errors continued · PR #41 rolled back\nBackup on-call paged",
      "Rollback PR #44 merged at 19:23\nPosted to Slack · incident log updated",
    ]);
    expect(card(stages.kept)[3]).toBe(
      "× Errors continued · PR #41 kept on main\nBackup on-call paged",
    );
    expect(card(stages.rejected)[3]).toBe("× Rejected · every PR closed\nBackup on-call paged");
    expect(card(stages.failed).slice(3)).toEqual([
      "× Claude could not fix it\nBackup on-call paged",
      "Tests still fail after 3 attempts:\ncart.test.ts expects a 200 for an empty cart",
    ]);
    expect(textOf(stateWith(closedLens(closed(stages.failed)), board([])), "hint")).toMatch(
      /^TAP back /,
    );
  });

  it("lists the recent incidents on standby by how they closed", () => {
    const state = stateWith(
      initialLens,
      board([], { recent: [closed(stages.resolved, "INC-203"), closed(stages.failed, "INC-202")] }),
    );
    expect(textOf(state, "body")).toBe(
      "● ALL SYSTEMS NOMINAL\nServices: checkout-api, auth-api, worker (0 active)\n\n19:24 · INC-203 · checkout-api · resolved\n19:16 · INC-202 · checkout-api · failed",
    );
  });

  it("shows the instruction while the fix is revised", () => {
    const revising = onCard(
      board([
        incident({
          ...stages.ready,
          fix: {
            status: "revising",
            proposal: FIX,
            instruction: "Also log a warning to Sentry before returning 400",
            via: "voice",
          },
        }),
      ]),
    );
    expect(textOf(revising, "fix")).toBe(
      'PR #41 · revising…\n"Also log a warning to\nSentry before returning 4…',
    );
    expect(textOf(revising, "hint")).toMatch(/^▲ The fix is being revised /);
  });
});

describe("the cockpit layout", () => {
  it("keeps one set of containers across cursor, proposal, notice and count, so it never rebuilds", () => {
    const layout = (page: Page) =>
      page.containers.map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.width, h: c.height }));
    const base = layout(render(onCard(board([incident(stages.readyTwo)]))));
    for (const state of [
      onCard(board([incident(stages.readyTwo)]), { open: "cockpit", cursor: "revert" }),
      onCard(board([incident({ ...stages.readyTwo, notice: "Merge failed" }), OTHERS.search])),
      onCard(board([OTHERS.cart])),
    ]) {
      expect(layout(render(state))).toEqual(base);
    }
    expect(base.find((c) => c.id === 10)).toMatchObject({ x: SPARK.x, y: SPARK.y });
  });
});

function goldenBoard(): BoardMessage {
  const path = `${import.meta.dirname}/../../../packages/protocol/src/__golden__/board.json`;
  const parsed = parseServerMessage(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.ok || parsed.message.type !== "BOARD")
    throw new Error("the golden board is not a BOARD");
  return parsed.message;
}

const INPUTS: AppEvent[] = [
  { type: "tap" },
  { type: "double_tap" },
  { type: "scroll_up" },
  { type: "scroll_down" },
  { type: "hold_start" },
  { type: "hold_end" },
];

/** Every page reachable from `start` in `depth` inputs, a hold followed through to its end. */
function reachable(start: AppState, depth: number): Map<string, Page> {
  const pages = new Map<string, Page>();
  let frontier = [start];
  for (let d = 0; d <= depth; d++) {
    const next: AppState[] = [];
    for (const state of frontier) {
      const page = render(state);
      const key = textContents(page).join("|");
      if (pages.has(key)) continue;
      pages.set(key, page);
      for (const event of INPUTS) {
        const after = reduce(state, event, state.now).state;
        next.push(after);
        if (event.type === "hold_start") {
          next.push(reduce(after, { type: "tick" }, state.now + 1200).state);
          next.push(reduce(after, { type: "tick" }, state.now + 2000).state);
        }
      }
    }
    frontier = next;
  }
  return pages;
}

function assertFits(page: Page) {
  const capturing = page.containers.filter((c) => c.captures);
  expect(capturing).toHaveLength(1);
  expect(page.containers.length).toBeLessThanOrEqual(12);
  expect(page.containers.filter((c) => c.kind === "text").length).toBeLessThanOrEqual(8);
  expect(new Set(page.containers.map((c) => c.id)).size).toBe(page.containers.length);
  for (const c of page.containers) {
    expect(c.x + c.width).toBeLessThanOrEqual(GLASS_WIDTH);
    expect(c.y + c.height).toBeLessThanOrEqual(GLASS_HEIGHT);
    if (c.kind !== "text") continue;
    expect(utf8Bytes(c.content)).toBeLessThanOrEqual(TEXT_CONTAINER_MAX_BYTES);
    const lines = c.content.split("\n");
    // A line wider than its container wraps on the lens, and the container clips the overflow.
    for (const line of lines) {
      expect(textWidth(line), `${page.screen} ${c.name}: ${line}`).toBeLessThanOrEqual(c.width);
    }
    if (c.height > 1) {
      expect(lines.length * 27 + 8, `${page.screen} ${c.name}`).toBeLessThanOrEqual(c.height);
    }
  }
}

describe("the golden board", () => {
  const golden = goldenBoard();
  const now = golden.serverTime;

  it("reaches every screen it can, and every page fits the lens", () => {
    const starts: AppState[] = [
      stateWith(initialLens, golden, now),
      ...golden.incidents.map((i) =>
        stateWith({ focus: null, inboxCursor: i.incidentId, seen: new Set() }, golden, now),
      ),
      ...golden.incidents.map((i) => {
        const opened = reduce(
          stateWith({ focus: null, inboxCursor: i.incidentId, seen: new Set() }, golden, now),
          { type: "tap" },
          now,
        ).state;
        return opened;
      }),
      ...golden.recent.map((r) => stateWith(closedLens(r), golden, now)),
      stateWith(initialLens, { ...golden, incidents: [] }, now),
    ];
    const screens = new Set<string>();
    for (const start of starts) {
      for (const page of reachable(start, 6).values()) {
        assertFits(page);
        screens.add(page.screen);
      }
    }
    expect([...screens].sort()).toEqual(
      [
        "accept_confirm",
        "cockpit",
        "diagnosing",
        "inbox",
        "queued",
        "reject_confirm",
        "resolved",
        "runbook",
        "standby",
        "voice",
        "watching",
      ].sort(),
    );
  });

  it("refuses the golden re-testing fix with the protocol's reason", () => {
    const cart = stateWith({ focus: null, inboxCursor: "INC-210", seen: new Set() }, golden, now);
    const card = reduce(cart, { type: "tap" }, now).state;
    expect(textOf(card, "hint")).toMatch(/^▲ Re-testing: INC-207 merged first /);
    const tapped = reduce(card, { type: "tap" }, now);
    expect(tapped.effects).toEqual([]);
    expect(textOf(tapped.state, "hint")).toMatch(/^× Re-testing: INC-207 merged first /);
  });
});

describe("pages under stress", () => {
  const long = "word ".repeat(200);
  const states: AppState[] = [
    onCard(
      board([
        incident(
          { ...stages.readyTwo, notice: "x".repeat(400) },
          { service: "s".repeat(300), runbook: { ...LONG_RUNBOOK, title: "t".repeat(400) } },
        ),
        ...Array.from({ length: 12 }, (_, n) =>
          incident(stages.queued, { incidentId: `INC-${n}` }),
        ),
      ]),
    ),
    onCard(board([incident(stages.ready, { runbook: LONG_RUNBOOK })]), {
      open: "runbook",
      cursor: "runbook",
      step: 5,
    }),
    {
      ...onCard(
        board([
          incident({
            ...stages.ready,
            fix: {
              status: "tested",
              proposal: {
                ...FIX_WITH_DETAIL,
                tests: { kind: "counted", command: "c".repeat(200), passed: 99999, total: 99999 },
                pullRequest: {
                  ...FIX_WITH_DETAIL.pullRequest,
                  detail: {
                    ...PR_DETAIL,
                    title: "T".repeat(300),
                    lines: Array.from({ length: 120 }, () => `+${"\u2588".repeat(159)}`),
                    omittedLines: 9999,
                  },
                },
              },
            },
          }),
        ]),
        { open: "pr", cursor: "fix", proposal: "fix", headSha: SHA.fix, line: 115 },
      ),
      error: "e".repeat(2000),
    },
    stateWith(closedLens(closed({ ...stages.failed, reason: long })), board([])),
    stateWith(
      initialLens,
      board(
        Array.from({ length: 20 }, (_, n) =>
          incident(stages.watching, {
            incidentId: `INC-${n}`,
            service: "a-very-long-service-name-indeed",
            issues: Array(12).fill(ISSUE),
            errorRateSeries: [123456],
          }),
        ),
      ),
    ),
    stateWith(initialLens, {
      ...STANDBY,
      services: Array.from({ length: 200 }, (_, i) => `s-${i}`),
    }),
  ];

  it("keeps every page within the SDK's limits and every line on the lens", () => {
    for (const state of states) assertFits(render(state));
  });
});

describe("server text", () => {
  it("maps every string to lens glyphs once, where the board enters", () => {
    const b = board([
      incident(
        {
          ...stages.readyTwo,
          rootCause: "Cart ✓ empty",
          revert: { status: "preparing", commit: { sha: SHA.suspect, subject: "Add 🚨 promo" } },
        },
        { service: "checkout ✓" },
      ),
    ]);
    const state = reduce(
      stateWith(initialLens, null),
      { type: "socket_message", message: b },
      NOW,
    ).state;
    expect(textOf(state, "cause")).toBe("Cart √ empty");
    const revert = reduce(state, { type: "scroll_down" }, NOW).state;
    expect(textOf(revert, "fix")).toBe("Revert · preparing…\nRevert 3f2a1c9 Add promo");
  });
});

describe("undo countdown against the server clock", () => {
  it("shows 3 at the start of the window while the phone clock runs 5 s ahead", () => {
    const deadline = NOW + 3000;
    const b = board([incident({ ...stages.undo_window, undoDeadline: deadline })], {
      serverTime: NOW,
    });
    const phone = NOW + 5000;
    const state = reduce(
      { ...stateWith(initialLens, null), now: phone },
      { type: "socket_message", message: b },
      phone,
    ).state;
    expect(textOf(state, "headline")).toBe("Merging PR #41 in 3…");
    expect(nextTickIn(state)).toBe(100);
  });
});
