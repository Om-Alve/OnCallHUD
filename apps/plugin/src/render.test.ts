import { GLASS_HEIGHT, GLASS_WIDTH, TEXT_CONTAINER_MAX_BYTES } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import { type Container, textContents } from "./page";
import { nextTickIn, reduce, render } from "./reduce";
import { LEFT } from "./screens/chrome";
import { SPARK } from "./screens/cockpit";
import { type AppState, initialState } from "./state";
import {
  at,
  DIAGNOSIS,
  escalated,
  executing,
  failed,
  LONG_RUNBOOK,
  PR_DETAIL,
  ready,
  readyWithDetail,
  resolved,
  standby,
  stateWith,
  triaging,
  tweaking,
  undoWindow,
  update,
} from "./test-fixtures";
import { textWidth } from "./text";
import { initialView, type View } from "./view";

const NOW = at(19, 20);
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

const CASES: { screen: string; view: View; texts: string[] }[] = [
  {
    screen: "standby",
    view: { phase: "standby", standby },
    texts: [
      "ONCALL HUD · SHIFT ACTIVE",
      " ",
      "",
      "● ALL SYSTEMS NOMINAL\nServices: checkout-api, auth-api, worker (0 active)\n\n18:02 · INC-203 · checkout-api · resolved",
      "TAP sync status · 2×TAP exit on-call shift           19:20   WS √",
    ],
  },
  {
    screen: "diagnosing",
    view: { phase: "triaging", incident: triaging, nav: null },
    texts: [
      "[P1] SENTRY ALERT · checkout-api",
      " ",
      "",
      "√\n√\n▶",
      "Pulled stack trace (checkout.ts:84)\nMatched Notion Runbook #4 (Null Cart Guard)\nClaude drafting fix & running test suite...",
      "INC-204 · opened 19:14 · peak 42/min ▲",
      "Claude is on it · nothing to do yet                           19:20   WS √",
    ],
  },
  {
    screen: "cockpit",
    view: { phase: "ready", incident: ready, nav: { open: "cockpit", cursor: "reject" } },
    texts: [
      "[P1] checkout-api · INC-204",
      " ",
      "",
      "peak 42/min ▲ · 19:00–19:14",
      "Null cart.items in v2.14.3",
      "PR #412 · Tests 18/18 √\nGuard empty cart →\nreturn 400",
      "     ACCEPT             VOICE        ▶ REJECT             RUNBOOK",
      "HOLD speak · TAP open · 2×TAP runbook              19:20   WS √",
    ],
  },
  {
    screen: "accept_confirm",
    view: {
      phase: "ready",
      incident: ready,
      nav: { open: "accept", cursor: "accept", hold: { kind: "holding", since: NOW - 1200 } },
    },
    texts: [
      "CONFIRM MERGE · PR #412 · checkout-api",
      " ",
      "",
      "GitHub\nSlack\nNotion",
      "Merge PR #412 · Tests 18/18 √\nPost the fix to Slack\nWrite the INC-204 post-mortem",
      "████████████▁▁▁▁▁▁▁▁",
      "Holding… 1.2 s of 2.0 s",
      "HOLD the ring 2 s to merge · TAP back                  19:20   WS √",
    ],
  },
  {
    screen: "reject_confirm",
    view: {
      phase: "ready",
      incident: ready,
      nav: { open: "reject", cursor: "reject", sent: false },
    },
    texts: [
      "REJECT FIX · PR #412 · checkout-api",
      " ",
      "",
      "GitHub\nPage\nNotion",
      "Close PR #412 with a rejection note\nThe backup on-call, for manual triage\nMark INC-204 escalated",
      "Agent fix: Guard empty cart → return 400",
      "TAP reject and page · SCROLL back                       19:20   WS √",
    ],
  },
  {
    screen: "runbook",
    view: { phase: "ready", incident: ready, nav: { open: "runbook", cursor: "accept", step: 1 } },
    texts: [
      "RUNBOOK · Null Cart Guard · 1/3 done",
      " ",
      "",
      "\n▶\n",
      "■\n□\n□",
      "1. Confirm errors started with the last deploy\n2. Guard empty cart and return 400\n3. Watch the error rate return to baseline",
      "SCROLL move · TAP check · 2×TAP back               19:20   WS √",
    ],
  },
  {
    screen: "revising",
    view: { phase: "tweaking", incident: tweaking, nav: null },
    texts: [
      "REVISING FIX · PR #412 · checkout-api",
      " ",
      "",
      '"Also log a warning to Sentry before returning 400"',
      "▶ Claude is updating PR #412\nand re-running the tests…",
      "Nothing to do · the lens updates by itself              19:20   WS √",
    ],
  },
  {
    screen: "undo",
    view: { phase: "undo_window", incident: undoWindow, nav: { undoSent: false } },
    texts: [
      "ACCEPTED · PR #412 · checkout-api",
      " ",
      "",
      "Merging PR #412 in 3…",
      "██████████████████████████",
      "PR #412 · Tests 18/18 √\nThen: post to Slack · write the post-mortem",
      "TAP or SCROLL to undo                                            19:20   WS √",
    ],
  },
  {
    screen: "merging",
    view: { phase: "executing", incident: executing, nav: null },
    texts: [
      "MERGING · PR #412 · checkout-api",
      " ",
      "",
      "▶ Merging PR #412…",
      "PR #412 · Tests 18/18 √\nPosting to Slack · writing the post-mortem",
      "Nothing to do · the lens updates by itself              19:20   WS √",
    ],
  },
  {
    screen: "resolved",
    view: { phase: "resolved", incident: resolved, nav: null },
    texts: [
      "RESOLVED · INC-204 · checkout-api",
      " ",
      "",
      "√ PR #412 merged\nResolved in 6 min 14 s",
      "Posted to Slack\nPost-mortem for INC-204 written to Notion",
      "TAP back to standby                                                19:20   WS √",
    ],
  },
  {
    screen: "escalated",
    view: { phase: "escalated", incident: escalated, nav: null },
    texts: [
      "ESCALATED · INC-204 · checkout-api",
      " ",
      "",
      "× PR #412 closed\nBackup on-call paged",
      "Escalated 3 min 40 s after the alert\nPosted to Slack · incident log updated",
      "TAP back to standby                                                19:20   WS √",
    ],
  },
  {
    screen: "failed",
    view: { phase: "failed", incident: failed, nav: null },
    texts: [
      "NEEDS A HUMAN · INC-204 · checkout-api",
      " ",
      "",
      "× Claude could not fix it\nBackup on-call paged",
      "Tests still fail after 3 attempts:\ncart.test.ts expects a 200 for an empty cart",
      "TAP back to standby                                                19:20   WS √",
    ],
  },
];

describe("render", () => {
  for (const { screen, view, texts } of CASES) {
    it(`draws the ${screen} screen`, () => {
      const page = render(stateWith(view, NOW));
      expect(page.screen).toBe(screen);
      expect(textContents(page)).toEqual(texts);
    });
  }
});

const textOf = (state: AppState, name: string) => {
  const container = render(state).containers.find((c) => c.name === name);
  if (container?.kind !== "text") throw new Error(`no text container ${name}`);
  return container.content;
};
const brightnessOf = (state: AppState, name: string) => {
  const container = render(state).containers.find((c) => c.name === name);
  if (container?.kind !== "text") throw new Error(`no text container ${name}`);
  return container.brightness;
};

const readyState = (
  incident = ready,
  nav: Extract<View, { phase: "ready" }>["nav"] = { open: "cockpit", cursor: "accept" },
) => stateWith({ phase: "ready", incident, nav }, NOW);

describe("cockpit", () => {
  it("draws the cursor on each menu item without moving the others", () => {
    expect(
      ["accept", "voice", "reject", "runbook"].map((cursor) =>
        textOf(readyState(ready, { open: "cockpit", cursor: cursor as "accept" }), "menu"),
      ),
    ).toEqual([
      "▶ ACCEPT             VOICE             REJECT             RUNBOOK",
      "     ACCEPT        ▶ VOICE             REJECT             RUNBOOK",
      "     ACCEPT             VOICE        ▶ REJECT             RUNBOOK",
      "     ACCEPT             VOICE             REJECT        ▶ RUNBOOK",
    ]);
  });

  it("offers three items and no runbook hint when no runbook matched", () => {
    const { matchedRunbook: _r, ...diagnosis } = DIAGNOSIS;
    const state = readyState({ ...ready, diagnosis });
    expect(textOf(state, "menu")).toBe("▶ ACCEPT             VOICE             REJECT");
    expect(textOf(state, "hint")).toBe(
      "HOLD speak · SCROLL move · TAP open                 19:20   WS √",
    );
  });

  it("puts the incident notice on the hint line, bright", () => {
    const state = readyState({ ...ready, notice: "Merge failed: branch protection" });
    expect(textOf(state, "hint")).toBe(
      "▲ Merge failed: branch protection                         19:20   WS √",
    );
    expect(brightnessOf(state, "hint")).toBe(4);
  });

  it("waits for the error series without a number or a time range", () => {
    expect(textOf(readyState({ ...ready, errorRateSeries: [] }), "legend")).toBe(
      "… loading the error rate",
    );
  });

  it("keeps the peak and drops the rising mark once the rate stops rising", () => {
    expect(textOf(readyState({ ...ready, errorRateSeries: [40, 42, 30] }), "legend")).toBe(
      "peak 42/min · 19:12–19:14",
    );
  });

  it("still leads with the peak a minute after the burst, when the latest minute is 0", () => {
    expect(textOf(readyState({ ...ready, errorRateSeries: [0, 3, 12, 0] }), "legend")).toBe(
      "peak 12/min · 19:11–19:14",
    );
  });

  it("marks a rise in the latest minute even below the peak", () => {
    expect(textOf(readyState({ ...ready, errorRateSeries: [0, 12, 2, 5] }), "legend")).toBe(
      "peak 12/min ▲ · 19:11–19:14",
    );
  });

  it("fits a four-digit peak with the time range in the legend's width", () => {
    const legend = textOf(readyState({ ...ready, errorRateSeries: [40, 1234, 1500] }), "legend");
    expect(legend).toBe("peak 1.5k/min ▲ · 19:12–19:14");
    expect(textWidth(legend)).toBeLessThanOrEqual(SPARK.x + SPARK.width - LEFT);
  });

  it("wraps the longest legal cause and fix at phrase boundaries with no stray fragment", () => {
    const state = readyState({
      ...ready,
      diagnosis: {
        ...DIAGNOSIS,
        rootCauseOneLiner: "Null cart.items from v2.14.3 (cart.ts)",
        proposedFixOneLiner: "Guard empty cart.items -> return 400 (PR3)",
      },
    });
    expect(textOf(state, "cause")).toBe("Null cart.items from\nv2.14.3 (cart.ts)");
    expect(textOf(state, "fix")).toBe(
      "PR #412 · Tests 18/18 √\nGuard empty cart.items →\nreturn 400 (PR3)",
    );
  });

  it("marks failing tests with ×", () => {
    const state = readyState({
      ...ready,
      diagnosis: { ...DIAGNOSIS, pullRequest: { ...DIAGNOSIS.pullRequest, testsPassed: 17 } },
    });
    expect(textOf(state, "fix").split("\n")[0]).toBe("PR #412 · Tests 17/18 ×");
  });

  it("keeps one container layout across cursor, notice and series, so it never rebuilds", () => {
    const layout = (state: AppState) =>
      render(state).containers.map((c: Container) => {
        if (c.kind === "text") {
          const { content: _c, brightness: _b, ...rest } = c;
          return rest;
        }
        if (c.kind === "image") {
          const { pixels: _p, ...rest } = c;
          return rest;
        }
        return c;
      });
    const base = layout(readyState());
    const variants = [
      readyState(ready, { open: "cockpit", cursor: "reject" }),
      readyState(ready, { open: "cockpit", cursor: "runbook" }),
      readyState({ ...ready, notice: "Merge failed: branch protection" }),
      readyState({ ...ready, errorRateSeries: [] }),
      { ...readyState(), connection: "offline" as const },
      { ...readyState(), error: "REJECT_FIX is not allowed while tweaking" },
    ];
    for (const state of variants) expect(layout(state)).toEqual(base);
    expect(base.map((c) => [c.kind, c.id, c.name, c.x, c.y, c.width, c.height])).toEqual([
      ["text", 1, "title", 16, 4, 544, 35],
      ["text", 2, "input", 562, 0, 14, 288],
      ["text", 3, "rule", 16, 42, 544, 1],
      ["image", 10, "spark", 8, 50, 280, 128],
      ["text", 5, "legend", 16, 180, 272, 35],
      ["text", 6, "cause", 300, 48, 260, 62],
      ["text", 7, "fix", 300, 114, 260, 89],
      ["text", 8, "menu", 16, 216, 544, 35],
      ["text", 4, "hint", 16, 250, 544, 35],
    ]);
  });

  it("draws an empty series as a sparkline image of the same size", () => {
    const image = render(readyState({ ...ready, errorRateSeries: [] })).containers.find(
      (c) => c.kind === "image",
    );
    expect(image?.kind === "image" && image.pixels.length).toBe(280 * 128);
  });
});

describe("accept confirm", () => {
  const confirm = (
    hold: Extract<Extract<View, { phase: "ready" }>["nav"], { open: "accept" }>["hold"],
  ) => readyState(ready, { open: "accept", cursor: "accept", hold });

  it("shows an empty bar before the hold", () => {
    const state = confirm({ kind: "idle" });
    expect(textOf(state, "bar")).toBe("▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁");
    expect(textOf(state, "caption")).toBe("Hold 2 s to merge · 3 s to undo");
  });

  it("says the ring was released early, brightly, and shows an empty bar", () => {
    const state = confirm({ kind: "released_early" });
    expect(textOf(state, "bar")).toBe("▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁");
    expect(textOf(state, "hint")).toBe(
      "Released early · nothing sent · hold the full 2 s    19:20   WS √",
    );
    expect(brightnessOf(state, "hint")).toBe(4);
  });

  it("shows a full bar while the server answers the accept", () => {
    const state = confirm({ kind: "sent" });
    expect(textOf(state, "bar")).toBe("████████████████████");
    expect(textOf(state, "caption")).toBe("Accepted · waiting for the server…");
  });
});

describe("PR detail", () => {
  const pr = (line: number) => readyState(readyWithDetail, { open: "pr", cursor: "accept", line });

  it("offers the PR from the accept confirm when the server sent its detail", () => {
    const state = readyState(readyWithDetail, {
      open: "accept",
      cursor: "accept",
      hold: { kind: "idle" },
    });
    expect(textOf(state, "hint")).toBe(
      "HOLD 2 s merge · 2×TAP PR · TAP back                 19:20   WS √",
    );
  });

  const columns = (state: AppState) =>
    ["gutter", "diff-bright", "diff-context", "diff-removed"].map((name) => [
      name,
      brightnessOf(state, name),
      textOf(state, name).split("\n"),
    ]);

  it("puts headings and added lines bright, context dimmer and removed lines dimmest", () => {
    expect(textOf(pr(0), "title")).toBe("PR #412 · Guard the empty cart · 1–6/13");
    expect(columns(pr(0))).toEqual([
      ["gutter", 4, ["■", "", "", "-", "+", "+"]],
      [
        "diff-bright",
        4,
        [
          "src/checkout.ts +3 -1",
          "",
          "",
          "",
          " if (cart.items.length === 0) {",
          '  throw new HttpError(400, "Cart is empty");',
        ],
      ],
      ["diff-context", 2, ["", "@@ line 82", " const total = priceCart(cart);", "", "", ""]],
      ["diff-removed", 0, ["", "", "", " const first = cart.items[0].price;", "", ""]],
    ]);
    expect(textOf(pr(0), "hint")).toBe(
      "SCROLL page · TAP back to merge                         19:20   WS √",
    );
  });

  it("shows the last page and its position", () => {
    expect(textOf(pr(7), "title")).toBe("PR #412 · Guard the empty cart · 8–13/13");
    expect(textOf(pr(7), "gutter").split("\n")).toEqual(["■", "", "+", "+", "+", "+"]);
    expect(textOf(pr(7), "diff-bright").split("\n")).toEqual([
      "test/checkout.test.ts +4 -0",
      "",
      'it("rejects an empty cart with 400", () => {',
      ' const cart = { id: "c", items: [] };',
      " assert.throws(() => checkout(cart), /Cart is empty/);",
      "});",
    ]);
  });

  it("ends with a line saying how much GitHub holds beyond what was sent", () => {
    const cut = {
      ...readyWithDetail,
      diagnosis: {
        ...readyWithDetail.diagnosis,
        pullRequest: {
          ...readyWithDetail.diagnosis.pullRequest,
          detail: { ...PR_DETAIL, omittedLines: 40 },
        },
      },
    };
    const state = readyState(cut, { open: "pr", cursor: "accept", line: 8 });
    expect(textOf(state, "title")).toBe("PR #412 · Guard the empty cart · 9–14/14");
    expect(textOf(state, "gutter").split("\n").at(-1)).toBe("");
    expect(textOf(state, "diff-context").split("\n").at(-1)).toBe("… 40 more lines on GitHub");
  });

  it("draws a blank context line as an empty row, not a file heading", () => {
    const blank = {
      ...readyWithDetail,
      diagnosis: {
        ...readyWithDetail.diagnosis,
        pullRequest: {
          ...readyWithDetail.diagnosis.pullRequest,
          detail: { ...PR_DETAIL, lines: ["src/a.ts +1 -0", "@@ line 3", " ", "+x"] },
        },
      },
    };
    const state = reduce(
      reduce(
        reduce(stateWith(initialView, NOW), { type: "socket_message", message: update(blank) }, NOW)
          .state,
        { type: "tap" },
        NOW,
      ).state,
      { type: "double_tap" },
      NOW,
    ).state;
    expect(textOf(state, "gutter").split("\n")).toEqual(["■", "", "", "+"]);
    expect(textOf(state, "diff-context").split("\n")).toEqual(["", "@@ line 3", "", ""]);
  });

  it("keeps the title the same length on every page", () => {
    const long = {
      ...readyWithDetail,
      diagnosis: {
        ...readyWithDetail.diagnosis,
        pullRequest: {
          ...readyWithDetail.diagnosis.pullRequest,
          detail: { ...PR_DETAIL, title: "Skip the first-item promotion for empty carts" },
        },
      },
    };
    const title = (line: number) =>
      textOf(readyState(long, { open: "pr", cursor: "accept", line }), "title");
    expect([title(0), title(4)]).toEqual([
      "PR #412 · Skip the first-item promotion for emp… · 1–6/13",
      "PR #412 · Skip the first-item promotion for emp… · 5–10/13",
    ]);
  });

  it("shows six full rows of narrow multi-byte glyphs within the byte limit", () => {
    for (const glyph of ["·", "√", "…", "█"]) {
      const lines = Array.from({ length: 6 }, (_, i) => `${"+- "[i % 3]}${glyph.repeat(159)}`);
      const wide = {
        ...readyWithDetail,
        diagnosis: {
          ...readyWithDetail.diagnosis,
          pullRequest: {
            ...readyWithDetail.diagnosis.pullRequest,
            detail: { ...PR_DETAIL, lines },
          },
        },
      };
      const state = readyState(wide, { open: "pr", cursor: "accept", line: 0 });
      const page = render(state);
      for (const content of textContents(page)) {
        expect(utf8Bytes(content)).toBeLessThanOrEqual(TEXT_CONTAINER_MAX_BYTES);
      }
      expect(textOf(state, "gutter").split("\n")).toEqual(["+", "-", "", "+", "-", ""]);
      const bright = textOf(state, "diff-bright").split("\n");
      expect(bright[0]?.endsWith("…")).toBe(true);
      expect(bright[0]?.startsWith(glyph.repeat(10))).toBe(true);
    }
  });
});

describe("undo bar", () => {
  const undo = (now: number, undoSent = false) =>
    stateWith({ phase: "undo_window", incident: undoWindow, nav: { undoSent } }, now);

  it("counts down in whole seconds and drains the bar", () => {
    expect(textOf(undo(undoWindow.undoDeadline - 1500), "headline")).toBe("Merging PR #412 in 2…");
    expect(textOf(undo(undoWindow.undoDeadline - 1500), "bar")).toBe("█████████████▁▁▁▁▁▁▁▁▁▁▁▁▁");
    expect(textOf(undo(undoWindow.undoDeadline - 400), "headline")).toBe("Merging PR #412 in 1…");
    expect(textOf(undo(undoWindow.undoDeadline + 200), "headline")).toBe("Merging PR #412…");
  });

  it("says the undo went out", () => {
    expect(textOf(undo(NOW, true), "hint")).toBe(
      "Undo sent · waiting for the server…                        19:20   WS √",
    );
  });
});

describe("runbook", () => {
  const long = { ...ready, diagnosis: { ...DIAGNOSIS, matchedRunbook: LONG_RUNBOOK } };
  const at = (step: number) => readyState(long, { open: "runbook", cursor: "accept", step });

  it("shows the selected step in full and cuts the others to one line", () => {
    const state = at(0);
    expect(textOf(state, "title")).toBe("RUNBOOK · Checkout 5xx after a deploy · 2/8 done");
    expect(textOf(state, "cursor")).toBe("▶\n\n\n\n\n");
    expect(textOf(state, "checks")).toBe("■\n\n■\n□\n□\n□");
    expect(textOf(state, "steps")).toBe(
      [
        "1. Confirm the error spike lines up",
        "    with the latest checkout-api deploy",
        "2. Check the Sentry release health page for the new…",
        "3. Compare the failing request payloads with yester…",
        "4. Roll back the deploy if more than five percent of…",
        "5. Guard the empty cart path and return a 400 inst…",
      ].join("\n"),
    );
  });

  it("scrolls to keep one step of look-ahead under the cursor and stops at the end", () => {
    expect(textOf(at(4), "steps").split("\n")[0]).toBe(
      "2. Check the Sentry release health page for the new…",
    );
    expect(textOf(at(7), "steps").split("\n")).toEqual([
      "3. Compare the failing request payloads with yester…",
      "4. Roll back the deploy if more than five percent of…",
      "5. Guard the empty cart path and return a 400 inst…",
      "6. Add a regression test that posts an empty cart to…",
      "7. Watch the error rate return to baseline for fifteen…",
      "8. Write up the timeline in the incident channel",
    ]);
  });
});

describe("standby", () => {
  it("marks the last snapshot as last known while offline", () => {
    const state = {
      ...stateWith({ phase: "standby", standby }, NOW),
      connection: "offline" as const,
    };
    expect(textOf(state, "hint")).toBe(
      "TAP sync status · 2×TAP exit on-call shift           19:20   WS ×",
    );
    expect(brightnessOf(state, "hint")).toBe(4);
    expect(textOf(state, "body").split("\n")[0]).toBe("○ ALL SYSTEMS NOMINAL · last known");
  });

  it("shows connecting, connected and unreachable before any snapshot", () => {
    const body = (connection: AppState["connection"]) =>
      textOf({ ...initialState(NOW), connection }, "body");
    expect(body("connecting")).toBe("○ CONNECTING\nWaiting for the OnCall server…");
    expect(body("online")).toBe("○ CONNECTED\nWaiting for the first status…");
    expect(body("offline")).toBe("× SERVER UNREACHABLE\nRetrying in the background…");
  });
});

describe("every page", () => {
  const stress: AppState[] = [
    ...CASES.map(({ view }) => stateWith(view, NOW)),
    readyState({
      ...ready,
      notice: "x".repeat(400),
      diagnosis: {
        ...DIAGNOSIS,
        rootCauseOneLiner: "Null cart.items from v2.14.3 (cart.ts)",
        proposedFixOneLiner: "Guard empty cart.items -> return 400 (PR3)",
        matchedRunbook: { ...LONG_RUNBOOK, steps: LONG_RUNBOOK.steps.map((s) => s.repeat(20)) },
      },
    }),
    readyState(
      {
        ...ready,
        diagnosis: { ...DIAGNOSIS, matchedRunbook: { ...LONG_RUNBOOK, title: "t".repeat(500) } },
      },
      { open: "runbook", cursor: "runbook", step: 3 },
    ),
    { ...readyState(), error: "e".repeat(2000) },
    readyState(
      {
        ...readyWithDetail,
        diagnosis: {
          ...readyWithDetail.diagnosis,
          pullRequest: {
            ...readyWithDetail.diagnosis.pullRequest,
            detail: {
              ...PR_DETAIL,
              title: "T".repeat(300),
              lines: Array.from({ length: 120 }, () => `+${"\u2588".repeat(159)}`),
              omittedLines: 9999,
            },
          },
        },
      },
      { open: "pr", cursor: "accept", line: 115 },
    ),
    readyState(
      { ...ready, service: "s".repeat(300) },
      {
        open: "voice",
        cursor: "voice",
        voice: { kind: "recording", since: NOW - 9000, level: 3 },
      },
    ),
    readyState(ready, {
      open: "voice",
      cursor: "voice",
      voice: { kind: "sending", since: NOW, heldMs: 1e9 },
    }),
    stateWith(
      { phase: "failed", incident: { ...failed, reason: "why ".repeat(400) }, nav: null },
      NOW,
    ),
    stateWith(
      {
        phase: "standby",
        standby: { ...standby, services: Array.from({ length: 200 }, (_, i) => `service-${i}`) },
      },
      NOW,
    ),
  ];

  it("keeps every text within the container byte limit", () => {
    for (const state of stress) {
      for (const text of textContents(render(state))) {
        expect(utf8Bytes(text)).toBeLessThanOrEqual(TEXT_CONTAINER_MAX_BYTES);
      }
    }
  });

  it("has exactly one event-capturing container, which shows nothing", () => {
    for (const state of stress) {
      const capturing = render(state).containers.filter((c) => c.captures);
      expect(capturing).toHaveLength(1);
      expect(capturing[0]?.kind === "text" && capturing[0].content).toBe(" ");
    }
  });

  it("stays within the SDK's container limits and on the lens", () => {
    for (const state of stress) {
      const { containers } = render(state);
      expect(containers.length).toBeLessThanOrEqual(12);
      expect(containers.filter((c) => c.kind === "text").length).toBeLessThanOrEqual(8);
      expect(new Set(containers.map((c) => c.id)).size).toBe(containers.length);
      for (const c of containers) {
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.x + c.width).toBeLessThanOrEqual(GLASS_WIDTH);
        expect(c.y + c.height).toBeLessThanOrEqual(GLASS_HEIGHT);
      }
    }
  });
});

describe("server text", () => {
  it("draws a ✓ in a step label as √", () => {
    const incident = {
      ...triaging,
      steps: [{ id: "pr", label: "Draft PR #17 · tests 17/17 ✓", status: "done" as const }],
    };
    const state = reduce(
      stateWith(initialView, NOW),
      {
        type: "socket_message",
        message: update(incident),
      },
      NOW,
    ).state;
    expect(textOf(state, "steps")).toBe("Draft PR #17 · tests 17/17 √");
  });

  it("maps diff lines to lens glyphs, keeping tabs as spaces and indentation", () => {
    const detail = {
      ...PR_DETAIL,
      title: "Guard ✓ the cart 🚨",
      lines: ["src/cart.ts +1 -0", "@@ line 3", '+\tif (!cart) log("✓ 🚨 é");'],
    };
    const incident = {
      ...readyWithDetail,
      diagnosis: {
        ...readyWithDetail.diagnosis,
        pullRequest: { ...readyWithDetail.diagnosis.pullRequest, detail },
      },
    };
    const opened = reduce(
      reduce(
        reduce(
          stateWith(initialView, NOW),
          { type: "socket_message", message: update(incident) },
          NOW,
        ).state,
        { type: "tap" },
        NOW,
      ).state,
      { type: "double_tap" },
      NOW,
    ).state;
    expect(textOf(opened, "title")).toBe("PR #412 · Guard √ the cart · 1–3/3");
    expect(textOf(opened, "diff-bright").split("\n")).toEqual([
      "src/cart.ts +1 -0",
      "",
      ' if (!cart) log("√ ? ?");',
    ]);
  });
});

describe("undo countdown against the server clock", () => {
  it("shows 3 at the start of the window while the phone clock runs 5 s ahead", () => {
    const serverTime = undoWindow.undoDeadline - 3000;
    const phoneNow = serverTime + 5000;
    const state = reduce(
      stateWith(initialView, phoneNow),
      { type: "socket_message", message: update(undoWindow, serverTime) },
      phoneNow,
    ).state;
    expect(textOf(state, "headline")).toBe("Merging PR #412 in 3…");
    expect(nextTickIn(state)).toBe(100);
  });
});

describe("voice screen", () => {
  const voice = (v: Extract<View, { phase: "ready" }>["nav"] & { open: "voice" }, now = NOW) =>
    stateWith({ phase: "ready", incident: ready, nav: v }, now);

  it("asks the wearer to hold and speak when opened from the menu", () => {
    const page = render(voice({ open: "voice", cursor: "voice", voice: { kind: "idle" } }));
    expect(page.screen).toBe("voice");
    expect(textContents(page)).toEqual([
      "VOICE TWEAK · PR #412 · checkout-api",
      " ",
      "",
      "○ Hold the ring and say the change",
      "▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁",
      'e.g. "Also log a warning before returning 400"\nFix now: Guard empty cart → return 400',
      "HOLD speak · RELEASE send · 2×TAP back            19:20   WS √",
    ]);
  });

  it("shows the elapsed time and the input level while recording", () => {
    const page = render(
      voice(
        { open: "voice", cursor: "accept", voice: { kind: "recording", since: NOW, level: 0.62 } },
        NOW + 1400,
      ),
    );
    expect(textContents(page)).toEqual([
      "VOICE TWEAK · PR #412 · checkout-api",
      " ",
      "",
      "● Listening… 1.4 s of 10.0 s",
      "████████████▁▁▁▁▁▁▁▁",
      "Release the ring to send it to Claude\nFix now: Guard empty cart → return 400",
      "RELEASE send · 2×TAP cancel                                19:20   WS √",
    ]);
  });

  it("says the audio is on its way while sending", () => {
    const page = render(
      voice({
        open: "voice",
        cursor: "accept",
        voice: { kind: "sending", since: NOW, heldMs: 1500 },
      }),
    );
    expect(textContents(page)).toEqual([
      "VOICE TWEAK · PR #412 · checkout-api",
      " ",
      "",
      "▶ Sending 1.5 s of audio…",
      "Transcribing…",
      "Then Claude revises PR #412 and re-runs the tests\nFix now: Guard empty cart → return 400",
      "Waiting for the transcript · 2×TAP back                 19:20   WS √",
    ]);
  });

  it("keeps one layout for idle, recording and sending", () => {
    const layout = (state: AppState) =>
      render(state).containers.map((c) => [c.kind, c.id, c.name, c.x, c.y, c.width, c.height]);
    const idle = layout(voice({ open: "voice", cursor: "voice", voice: { kind: "idle" } }));
    expect(
      layout(
        voice({
          open: "voice",
          cursor: "voice",
          voice: { kind: "recording", since: NOW, level: 1 },
        }),
      ),
    ).toEqual(idle);
    expect(
      layout(
        voice({
          open: "voice",
          cursor: "voice",
          voice: { kind: "sending", since: NOW, heldMs: 900 },
        }),
      ),
    ).toEqual(idle);
  });

  it("puts a voice hint on the cockpit, bright, without changing its layout", () => {
    const state = readyState(ready, {
      open: "cockpit",
      cursor: "voice",
      hint: "Too short · hold the ring while you speak",
    });
    expect(textOf(state, "hint")).toBe(
      "Too short · hold the ring while you speak              19:20   WS √",
    );
    expect(brightnessOf(state, "hint")).toBe(4);
  });
});
