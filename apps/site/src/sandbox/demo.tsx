// The demo console on its own: http://127.0.0.1:5313/sandbox/demo.html mounts it inside the real
// DemoProvider. With `?fake` it runs against a rough stand-in instead, a few lines of scripted
// screens, so the console's states can be looked at before the simulation lands. Not built.

import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { DemoSection } from "../demo/Console";
import type {
  ActivityEvent,
  ActivitySource,
  Container,
  Demo,
  DemoSnapshot,
  IncidentSummary,
  RingInput,
} from "../sim/contract";
import "../styles.css";

type Phase =
  | "standby"
  | "diagnosing"
  | "cockpit"
  | "voice_rec"
  | "voice_wait"
  | "voice_review"
  | "voice_send"
  | "revising"
  | "accept"
  | "reject"
  | "pr"
  | "undo"
  | "merging"
  | "watching"
  | "regressed"
  | "keep"
  | "resolved"
  | "escalated"
  | "rolled_back"
  | "inbox";

function fakeDemo(): Demo {
  const listeners = new Set<() => void>();
  let phase: Phase = "standby";
  let cursor = 0;
  let since = 0;
  let hold: number | null = null;
  let early = false;
  let accepted = false;
  let hint: string | null = null;
  let connection: DemoSnapshot["connection"] = "connecting";
  let transcript = "";
  let incidents: IncidentSummary[] = [];
  let activity: ActivityEvent[] = [];
  let rollback = false;
  let nextId = 1;
  let n = 212;
  let snapshot: DemoSnapshot;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const log = (source: ActivitySource, title: string, detail?: string, code?: boolean) => {
    activity = [
      ...activity,
      {
        id: nextId++,
        at: Date.now(),
        source,
        title,
        ...(detail ? { detail } : {}),
        ...(code ? { code } : {}),
      },
    ];
  };
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
      emit();
    }, ms);
    timers.add(t);
  };
  const clearTimers = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };

  const text = (
    id: number,
    name: string,
    x: number,
    y: number,
    content: string,
    brightness: 0 | 1 | 2 | 3 | 4 = 4,
  ): Container => ({
    kind: "text",
    id,
    name,
    x,
    y,
    width: 560,
    height: 30,
    captures: false,
    content,
    brightness,
  });
  const clock = () => new Date().toTimeString().slice(0, 5);
  const page = (screen: string, title: string, body: string[], foot: string) => ({
    screen,
    containers: [
      text(1, "title", 8, 4, title),
      ...body.map((line, i) => text(10 + i, `b${i}`, 8, 54 + i * 30, line, 3)),
      text(
        2,
        "hint",
        8,
        250,
        `${hint ?? foot}      ${clock()}   ${connection === "offline" ? "WS ×" : "WS √"}`,
        hint ? 4 : 1,
      ),
    ],
  });
  const menu = (items: string[]) =>
    items.map((it, i) => `${i === cursor ? "▶ " : "     "}${it}`).join("      ");

  function build(): DemoSnapshot {
    const svc = incidents[0]?.service ?? "checkout-api";
    const title = `[P1] ${svc} · INC-${n}`;
    let p: DemoSnapshot["page"];
    let screen: string = phase;
    switch (phase) {
      case "standby":
        p = {
          screen: "standby",
          containers:
            connection === "online"
              ? []
              : [
                  text(
                    1,
                    "status",
                    8,
                    4,
                    connection === "offline"
                      ? "× On call · server unreachable · retrying"
                      : "○ On call · connecting…",
                    connection === "offline" ? 4 : 1,
                  ),
                ],
        };
        break;
      case "inbox":
        p = page(
          "inbox",
          `INBOX · ${incidents.length} open`,
          incidents.map((i, k) => `${k === cursor ? "▶ " : "  "}${i.incidentId} ${i.service}`),
          "SCROLL move · TAP open",
        );
        break;
      case "diagnosing":
        p = page(
          "diagnosing",
          `[P1] SENTRY ALERT · ${svc}`,
          ["√ Read the stack trace", "▶ Writing a fix and a test"],
          "Claude is on it · 2×TAP inbox",
        );
        break;
      case "cockpit":
      case "revising":
        screen = "cockpit";
        p = page(
          "cockpit",
          title,
          [
            "Cause: an empty cart reaches",
            "the total with no items",
            phase === "revising" ? `"${transcript}"` : "PR #41 · Tests 18/18 √",
            menu(["ACCEPT", "REJECT"]),
          ],
          phase === "revising"
            ? "▲ The fix is being revised"
            : "HOLD speak · TAP open · 2×TAP inbox",
        );
        if (phase === "revising") hint = null;
        p.containers[p.containers.length - 1] = text(
          2,
          "hint",
          8,
          250,
          `${hint ?? (phase === "revising" ? "▲ The fix is being revised" : "HOLD speak · TAP open · 2×TAP inbox")}      ${clock()}   WS √`,
        );
        {
          const m = p.containers.find((c) => c.kind === "text" && c.name === "b3");
          if (m && m.kind === "text") m.name = "menu";
        }
        break;
      case "regressed":
        p = page(
          "regressed",
          `REGRESSED · INC-${n} · ${svc}`,
          ["Errors after the", "merge: 4", menu(["ROLLBACK", "KEEP"])],
          "TAP open · SCROLL move · 2×TAP inbox",
        );
        {
          const m = p.containers.find((c) => c.kind === "text" && c.name === "b2");
          if (m && m.kind === "text") m.name = "menu";
        }
        break;
      case "voice_rec":
      case "voice_wait":
      case "voice_review":
      case "voice_send":
        screen = "voice";
        p = page(
          "voice",
          `VOICE · INC-${n}`,
          phase === "voice_rec"
            ? ["● Listening…", "▮▮▮▮▮▯▯▯"]
            : phase === "voice_wait"
              ? ["Transcribing…"]
              : [`"${transcript}"`],
          phase === "voice_rec"
            ? "RELEASE review · 2×TAP cancel"
            : phase === "voice_wait"
              ? "Waiting for the transcript · 2×TAP cancel"
              : phase === "voice_review"
                ? "TAP send · HOLD redo · 2×TAP cancel"
                : "Claude revises PR #41 next · 2×TAP back",
        );
        break;
      case "accept": {
        screen = "accept_confirm";
        const held = hold === null ? 0 : Math.min(2000, performance.now() - hold);
        const cells = Math.round((held / 2000) * 20);
        p = page(
          "accept_confirm",
          rollback ? "ROLLBACK · PR #44" : `ACCEPT · PR #41 · ${svc}`,
          [
            `[${"█".repeat(accepted ? 20 : cells)}${"·".repeat(accepted ? 0 : 20 - cells)}]`,
            accepted
              ? "Accepted · waiting for the server…"
              : hold !== null
                ? `Holding… ${(held / 1000).toFixed(1)} s of 2.0 s`
                : "Hold 2 s to merge · 3 s to undo",
          ],
          early
            ? "Released early · nothing sent · hold the full 2 s"
            : "HOLD 2 s merge · 2×TAP PR · TAP back",
        );
        break;
      }
      case "reject":
        screen = "reject_confirm";
        p = page(
          "reject_confirm",
          "REJECT?",
          ["Closes every PR", "Pages the backup on-call"],
          "TAP reject and page · SCROLL back",
        );
        break;
      case "keep":
        screen = "keep_confirm";
        p = page(
          "keep_confirm",
          "KEEP?",
          ["Keeps PR #41 on main", "Pages the backup on-call"],
          "TAP keep and page · SCROLL back",
        );
        break;
      case "pr":
        screen = "pr_detail";
        p = page(
          "pr_detail",
          "PR #41 · cart.ts",
          [
            "- const total = items.reduce(sum)",
            "+ if (items.length === 0) return 400",
            "+ const total = items.reduce(sum, 0)",
          ],
          "SCROLL page · TAP back to merge",
        );
        break;
      case "undo": {
        const left = Math.max(0, 3 - Math.floor((performance.now() - since) / 1000));
        p = page(
          "undo",
          `ACCEPTED · PR #41 · ${svc}`,
          [`Merging PR #41 in ${left}…`, "[████████████······]"],
          "TAP or SCROLL to undo",
        );
        break;
      }
      case "merging":
        p = page(
          "merging",
          `MERGING · PR #41 · ${svc}`,
          ["▶ Merging PR #41…"],
          "Nothing to do · 2×TAP inbox",
        );
        break;
      case "watching":
        p = page(
          "watching",
          `WATCHING · INC-${n} · ${svc}`,
          ["Merged fix PR #41", "No errors since the merge"],
          "Nothing to do · 2×TAP inbox",
        );
        break;
      case "resolved":
        p = page(
          "resolved",
          `RESOLVED · INC-${n} · ${svc}`,
          ["√ Fix PR #41 merged · no errors for 20 s", "Posted to Slack"],
          "TAP back",
        );
        break;
      case "escalated":
        p = page(
          "escalated",
          `ESCALATED · INC-${n} · ${svc}`,
          ["× Rejected · every PR closed", "Backup on-call paged"],
          "TAP back",
        );
        break;
      case "rolled_back":
        p = page(
          "rolled_back",
          `ROLLED BACK · INC-${n} · ${svc}`,
          ["× Errors continued · PR #41 rolled back", "Backup on-call paged"],
          "TAP back",
        );
        break;
    }
    return {
      page: p,
      screen,
      connection,
      incidents,
      activity,
      micOpen: phase === "voice_rec",
      canRegress: phase === "watching",
    };
  }

  function emit() {
    snapshot = build();
    for (const l of listeners) l();
  }

  const setPhase = (next: Phase) => {
    phase = next;
    since = performance.now();
    cursor = 0;
    hint = null;
    const map: Partial<Record<Phase, string>> = {
      diagnosing: "diagnosing",
      cockpit: "ready",
      undo: "undo_window",
      merging: "merging",
      watching: "watching",
      regressed: "regressed",
      resolved: "resolved",
      escalated: "escalated",
      rolled_back: "escalated",
    };
    const ph = map[next];
    if (ph && incidents[0]) {
      incidents = [
        { ...incidents[0], phase: ph, open: !["resolved", "escalated"].includes(ph) },
        ...incidents.slice(1),
      ];
    }
  };

  const toResolve = () => {
    setPhase("undo");
    log("glasses", "Accepted with a 2-second hold");
    later(3000, () => {
      setPhase("merging");
      log("github", "Merging PR #41");
      later(1500, () => {
        setPhase(rollback ? "rolled_back" : "watching");
        log(
          "github",
          "Merged PR #41 into main",
          "+ if (items.length === 0) {\n+   return res.status(400)\n+ }\n- const total = items.reduce(sum)\n+ const total = items.reduce(sum, 0)",
          true,
        );
        if (rollback) return;
        later(8000, () => {
          if (phase !== "watching") return;
          setPhase("resolved");
          log("slack", "Posted the summary to #incidents");
          log("notion", "Wrote the post-mortem for INC-212");
        });
      });
    });
  };

  setInterval(() => {
    if (phase === "accept" && hold !== null && !accepted && performance.now() - hold >= 2000) {
      accepted = true;
      later(400, () => {
        accepted = false;
        hold = null;
        toResolve();
      });
    }
    if (phase === "accept" || phase === "undo" || phase === "voice_rec") emit();
  }, 100);
  setTimeout(() => {
    connection = "online";
    emit();
  }, 1200);

  snapshot = build();

  const input = (e: RingInput) => {
    if (connection === "offline" && e !== "hold_end") {
      // Inputs still move the lens locally, as on the glasses.
    }
    switch (phase) {
      case "standby":
        break;
      case "inbox":
        if (e === "scroll_down") cursor = Math.min(incidents.length - 1, cursor + 1);
        if (e === "scroll_up") cursor = Math.max(0, cursor - 1);
        if (e === "tap") {
          phase = "cockpit";
        }
        break;
      case "diagnosing":
      case "merging":
      case "watching":
        if (e === "tap" || e === "double_tap") phase = "inbox";
        break;
      case "cockpit":
        hint = null;
        if (e === "scroll_down") cursor = 1;
        if (e === "scroll_up") cursor = 0;
        if (e === "tap") {
          if (cursor === 0) {
            phase = "accept";
            hold = null;
            early = false;
          } else phase = "reject";
        }
        if (e === "double_tap") phase = "inbox";
        if (e === "hold_start") {
          phase = "voice_rec";
          since = performance.now();
        }
        break;
      case "voice_rec":
        if (e === "hold_end" || e === "tap") {
          if (performance.now() - since < 400) {
            phase = "cockpit";
            hint = "Too short · hold the ring while you speak";
          } else {
            phase = "voice_wait";
            later(900, () => {
              phase = "voice_review";
            });
          }
        }
        if (e === "double_tap") {
          phase = "cockpit";
          hint = "Voice tweak cancelled · nothing sent";
        }
        break;
      case "voice_review":
        if (e === "tap") {
          phase = "voice_send";
          log("glasses", `Voice tweak: "${transcript}"`);
          later(700, () => {
            phase = "revising";
            log("agent", "Revising the fix with the tweak");
            later(2500, () => {
              phase = "cockpit";
              log("github", "Pushed a revision to PR #41 · tests 19/19");
            });
          });
        }
        if (e === "hold_start") {
          phase = "voice_rec";
          since = performance.now();
        }
        if (e === "double_tap") phase = "cockpit";
        break;
      case "accept":
        if (e === "hold_start") {
          hold = performance.now();
          early = false;
        } else if (e === "hold_end") {
          if (hold !== null && !accepted) early = true;
          hold = null;
        } else if (e === "double_tap") phase = "pr";
        else phase = rollback ? "regressed" : "cockpit";
        break;
      case "pr":
        if (e === "tap" || e === "double_tap") phase = "accept";
        break;
      case "reject":
        if (e === "tap") {
          setPhase("escalated");
          log("slack", "Rejected on the lens · paged the backup on-call");
        } else if (e !== "hold_start" && e !== "hold_end") phase = "cockpit";
        break;
      case "keep":
        if (e === "tap") setPhase("escalated");
        else if (e !== "hold_start" && e !== "hold_end") phase = "regressed";
        break;
      case "regressed":
        if (e === "scroll_down") cursor = 1;
        if (e === "scroll_up") cursor = 0;
        if (e === "tap") {
          if (cursor === 0) {
            rollback = true;
            phase = "accept";
          } else phase = "keep";
        }
        break;
      case "undo":
        if (e !== "hold_start" && e !== "hold_end") {
          clearTimers();
          setPhase("cockpit");
          log("glasses", "Undo");
        }
        break;
      case "resolved":
      case "escalated":
      case "rolled_back":
        if (e === "tap" || e === "double_tap") {
          incidents = incidents.filter((i) => i.open);
          phase = incidents.length > 0 ? "inbox" : "standby";
        }
        break;
    }
    emit();
  };

  return {
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => snapshot,
    crashes: [
      {
        id: "checkout",
        service: "checkout-api",
        title: "Empty cart at checkout",
        error: "TypeError: Cannot read properties of undefined (reading 'price')",
        request: "POST /checkout",
      },
      {
        id: "inventory",
        service: "inventory-api",
        title: "Reserve a negative quantity",
        error: "RangeError: Invalid array length",
        request: "POST /inventory/reserve",
        note: "Claude also offers a revert of the commit that caused it.",
      },
    ],
    crash(id) {
      const service = id === "checkout" ? "checkout-api" : "inventory-api";
      log(
        "app",
        `${id === "checkout" ? "POST /checkout" : "POST /inventory/reserve"} returned 500`,
      );
      log(
        "sentry",
        "New issue: TypeError in cart.ts",
        "TypeError: Cannot read properties of undefined (reading 'price')\n    at total (src/cart.ts:14:22)\n    at checkout (src/routes.ts:31:9)",
        true,
      );
      if (incidents.some((i) => i.service === service && i.open)) return emit();
      n = 212 + incidents.length;
      incidents = [
        ...incidents.filter((i) => i.open),
        {
          incidentId: `INC-${n}`,
          service,
          phase: "diagnosing",
          title: "TypeError",
          openedAt: Date.now(),
          open: true,
        },
      ];
      if (incidents.length === 1) {
        setPhase("diagnosing");
        log("server", `Opened INC-${n}`);
        later(1500, () => log("agent", "Reading the stack trace and src/cart.ts"));
        later(3500, () => {
          setPhase("cockpit");
          log("agent", "Fix written, 18/18 tests pass");
          log(
            "github",
            "Opened draft PR #41",
            '+ if (items.length === 0) {\n+   return res.status(400).json({ error: "empty cart" })\n+ }',
            true,
          );
        });
      }
      emit();
    },
    errorsAfterMerge() {
      if (phase !== "watching") return;
      setPhase("regressed");
      log("sentry", "4 more events after the merge");
      emit();
    },
    input,
    setTranscript(t) {
      transcript = t;
    },
    defaultTranscript: "Also log a warning before returning 400",
    setOnline(on) {
      connection = on ? "online" : "offline";
      log("glasses", on ? "Reconnected" : "Lost the connection");
      emit();
    },
    reset() {
      clearTimers();
      phase = "standby";
      incidents = [];
      activity = [];
      rollback = false;
      connection = "online";
      hold = null;
      emit();
    },
    dispose() {},
  };
}

const fake = new URLSearchParams(location.search).has("fake");

// The real simulation is loaded only without `?fake`, so a half-built one cannot break the stand-in.
const Real = lazy(async () => {
  const [{ DemoProvider }, { DemoConsole }] = await Promise.all([
    import("../sim/react"),
    import("../demo/DemoConsole"),
  ]);
  return {
    default: () => (
      <DemoProvider>
        <DemoConsole />
      </DemoProvider>
    ),
  };
});

createRoot(document.getElementById("root") as HTMLElement).render(
  fake ? (
    <DemoSection demo={fakeDemo()} />
  ) : (
    <Suspense>
      <Real />
    </Suspense>
  ),
);
