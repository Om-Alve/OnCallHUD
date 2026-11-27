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
import type { AppEvent, AppState } from "./state";
import {
  board,
  closed,
  FIX_WITH_DETAIL,
  ISSUE,
  incident,
  LONG_RUNBOOK,
  NOW,
  onCard,
  PR_DETAIL,
  SHA,
  STANDBY,
  stages,
  stateWith,
} from "./test-fixtures";
import { textWidth } from "./text";
import { type Card, initialLens, type Lens } from "./view";

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const textOf = (state: AppState, name: string) => {
  const c = render(state).containers.find((c) => c.name === name);
  return c?.kind === "text" ? c.content : "";
};

const closedLens = (recent: ReturnType<typeof closed>): Lens => ({
  focus: { phase: "closed", recent } as Card,
  inboxCursor: null,
  seen: new Set(),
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
    onCard(board([incident(stages.ready)]), {
      open: "voice",
      cursor: "voice",
      voice: { kind: "review", transcript: long },
    }),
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
