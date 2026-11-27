import type { Incident } from "@oncall-hud/protocol";
import { describe, expect, it } from "vitest";
import type { TextContainer } from "./page";
import { reduce, render } from "./reduce";
import { TEXT_PX } from "./screens/chrome";
import type { AppState } from "./state";
import { board, incident, issueOf, NOW, OTHERS, onCard, stages, stateWith } from "./test-fixtures";
import { textWidth } from "./text";
import { initialLens } from "./view";

const rowsOf = (state: AppState): TextContainer[] =>
  render(state).containers.filter(
    (c): c is TextContainer => c.kind === "text" && c.name.startsWith("row"),
  );
const linesOf = (state: AppState) => rowsOf(state).map((row) => row.content);
const titleOf = (state: AppState) => {
  const title = render(state).containers.find((c) => c.name === "title");
  return title?.kind === "text" ? title.content : "";
};
const inboxOf = (...incidents: Incident[]) => stateWith(initialLens, board(incidents));

// The two incidents of the board run: the same service, the same state, the same rate.
const inventory = issueOf(
  "7867364100",
  "RangeError: Invalid array length",
  "POST /inventory/reserve",
);
const twins = [
  incident(stages.readyTwo, { incidentId: "INC-204" }),
  incident(
    { ...stages.readyTwo, rootCause: "Negative qty reaches reserveStock" },
    { incidentId: "INC-205", issues: [inventory] },
  ),
];

describe("an inbox row", () => {
  it("tells two incidents of one service apart by id and cause", () => {
    expect(linesOf(inboxOf(...twins))).toEqual([
      "▶ P1  INC-204 · checkout-api                            Fix + revert √\n" +
        "           Empty cart reaches firstItemPromotion       42/min ▲",
      "     P1  INC-205 · checkout-api                            Fix + revert √\n" +
        "           Negative qty reaches reserveStock             42/min ▲",
    ]);
  });

  it("is bright under the cursor and dim elsewhere", () => {
    expect(rowsOf(inboxOf(...twins)).map((row) => row.brightness)).toEqual([4, 2]);
  });

  it("names the alert before there is a cause, keeping the end of a long error title", () => {
    const [queued, diagnosing] = linesOf(inboxOf(OTHERS.search, OTHERS.diagnosing));
    expect(queued).toBe(
      "▶ P1  INC-216 · search-api                         Waiting for agent\n" +
        "           TimeoutError: query exceeded 5000 ms        3/min ▲",
    );
    expect(diagnosing?.split("\n")[1]).toBe(
      "           TypeError: …of null (reading 'zip')                  42/min ▲",
    );
  });

  it("adds the culprit when it fits whole, and uses either one alone", () => {
    const alert = (title: string, culprit: string) =>
      linesOf(
        inboxOf(incident(stages.queued, { issues: [issueOf("1", title, culprit)] })),
      )[0]?.split("\n")[1];
    expect(alert("TypeError: x is undefined", "GET /cart")).toBe(
      "           TypeError: x is undefined · GET /cart            42/min ▲",
    );
    expect(alert("TypeError: x is undefined", "POST /checkout")).toBe(
      "           TypeError: x is undefined                              42/min ▲",
    );
    expect(alert("TypeError: x is undefined", "")).toBe(
      "           TypeError: x is undefined                              42/min ▲",
    );
    expect(alert("", "POST /checkout")).toBe(
      "           POST /checkout                                               42/min ▲",
    );
    expect(alert("KeyError: 'sku'", "app.services.checkout.pricing in first_item_promotion")).toBe(
      "           KeyError: 'sku'                                                 42/min ▲",
    );
  });

  it("cuts a long service before the id, the issue count or the status", () => {
    const long = incident(stages.readyTwo, {
      service: "checkout-api-eu-west-1-canary-shadow-traffic",
      issues: Array.from({ length: 12 }, (_, n) => issueOf(`${n}`, "Error", "x")),
    });
    expect(linesOf(inboxOf(long))[0]?.split("\n")[0]).toBe(
      "▶ P1  INC-212 · checkout-api-eu-west… ×12   Fix + revert √",
    );
  });

  it("cuts a long cause before the rate", () => {
    const wide = incident(
      { ...stages.ready, rootCause: "MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM" },
      { errorRateSeries: [1, 1234] },
    );
    expect(linesOf(inboxOf(wide))[0]?.split("\n")[1]).toBe(
      "           MMMMMMMMMMMMMMMMMMMMM…   1.2k/min ▲",
    );
  });

  it("shows the merged change once the incident is about the merge", () => {
    const watching = incident(
      { ...stages.watching, watchUntil: NOW + 192_000 },
      { errorRateSeries: [61, 12, 0] },
    );
    expect(linesOf(inboxOf(incident(stages.regressed), watching))).toEqual([
      "▶ P1  INC-212 · checkout-api                       Rollback ready √\n" +
        "           Guard empty cart → return 400                   42/min ▲",
      "     P1  INC-212 · checkout-api                           Watching 3:12\n" +
        "           Guard empty cart → return 400                         61/min",
    ]);
  });

  it("keeps the cause through the undo window", () => {
    const undo = incident({ ...stages.undo_window, undoDeadline: NOW + 2000 });
    expect(linesOf(inboxOf(undo))[0]).toBe(
      "▶ P1  INC-212 · checkout-api                                    Undo 2 s\n" +
        "           Empty cart reaches firstItemPromotion       42/min ▲",
    );
  });

  it("never runs past the line on any of these", () => {
    for (const state of [
      inboxOf(...twins),
      inboxOf(OTHERS.search, OTHERS.diagnosing, OTHERS.billing),
      inboxOf(OTHERS.cart),
    ]) {
      for (const line of linesOf(state).flatMap((row) => row.split("\n"))) {
        expect(textWidth(line), line).toBeLessThanOrEqual(TEXT_PX);
      }
    }
  });
});

describe("a full inbox", () => {
  const four = [incident(stages.readyTwo), OTHERS.billing, OTHERS.cart, OTHERS.search];

  it("shows three rows and says how many are below", () => {
    const state = inboxOf(...four);
    expect(rowsOf(state).map((row) => row.content.slice(0, 16))).toEqual([
      "▶ P1  INC-212 · ",
      "     P1  INC-213",
      "     P1  INC-210",
    ]);
    expect(titleOf(state)).toBe(
      "INBOX · 4 OPEN · 2 NEED YOU                                  ▼ 1 below",
    );
  });

  it("scrolls one row at a time once the cursor passes the last row shown", () => {
    let state = inboxOf(...four);
    for (let n = 0; n < 3; n++) state = reduce(state, { type: "scroll_down" }, NOW).state;
    expect(rowsOf(state).map((row) => [row.content.slice(0, 16), row.brightness])).toEqual([
      ["     P1  INC-213", 2],
      ["     P1  INC-210", 2],
      ["▶ P1  INC-216 · ", 4],
    ]);
    expect(titleOf(state)).toBe(
      "INBOX · 4 OPEN · 2 NEED YOU                                  ▲ 1 above",
    );
    state = reduce(state, { type: "scroll_down" }, NOW).state;
    expect(rowsOf(state)[2]?.content.startsWith("▶ P1  INC-216")).toBe(true);
  });

  it("says both when rows are hidden above and below", () => {
    const seven = [...four, OTHERS.diagnosing].concat(
      ["INC-301", "INC-302"].map((incidentId) => incident(stages.queued, { incidentId })),
    );
    let state = inboxOf(...seven);
    for (let n = 0; n < 3; n++) state = reduce(state, { type: "scroll_down" }, NOW).state;
    expect(titleOf(state)).toMatch(/^INBOX · 7 OPEN · 2 NEED YOU {2,}▲ 1 above · ▼ 3 below$/);
  });
});

describe("the count of other incidents on a card", () => {
  it("names the most urgent new one, cut first", () => {
    const diagnosing = incident(stages.diagnosing);
    expect(titleOf(onCard(board([diagnosing, OTHERS.search, OTHERS.billing])))).toBe(
      "[P1] SENTRY ALERT · checkout-api       +2 NEW · search-api",
    );
    expect(titleOf(onCard(board([diagnosing, OTHERS.billing, OTHERS.search])))).toBe(
      "[P1] SENTRY ALERT · checkout-api    +2 NEW · billing-work…",
    );
  });

  it("drops the name rather than cut the card's own title", () => {
    const grouped = incident(stages.readyTwo, {
      issues: [...incident(stages.ready).issues, issueOf("7867363999", "TypeError", "x")],
    });
    expect(titleOf(onCard(board([grouped, OTHERS.billing])))).toBe(
      "[P1] checkout-api · INC-212 · 2 errors                          +1 NEW",
    );
  });
});
