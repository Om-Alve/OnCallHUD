import { HOLD_TO_ACCEPT_MS, type Phase } from "@oncall-hud/protocol";
import type { Effect, InputEvent } from "./state";
import { menuFor, type ReadyNav, type View, type ViewOf } from "./view";

export interface Nav {
  view: View;
  effects: Effect[];
}

const stay = (view: View): Nav => ({ view, effects: [] });
const SYNC: Effect = { type: "send", message: { type: "SYNC" } };

function moveCursor(view: ViewOf<"ready">, delta: number): ReadyNav {
  const menu = menuFor(view.incident);
  const index = Math.max(0, menu.indexOf(view.nav.cursor));
  const next = Math.min(menu.length - 1, Math.max(0, index + delta));
  return { open: "cockpit", cursor: menu[next] ?? "accept" };
}

function withNav(view: ViewOf<"ready">, nav: ReadyNav): View {
  return { ...view, nav };
}

function cockpitInput(view: ViewOf<"ready">, event: InputEvent): Nav {
  const { cursor } = view.nav;
  const hasRunbook = view.incident.diagnosis.matchedRunbook !== undefined;
  switch (event.type) {
    case "scroll_up":
      return stay(withNav(view, moveCursor(view, -1)));
    case "scroll_down":
      return stay(withNav(view, moveCursor(view, 1)));
    case "tap":
      if (cursor === "accept") {
        return stay(withNav(view, { open: "accept", cursor, hold: { kind: "idle" } }));
      }
      if (cursor === "reject") return stay(withNav(view, { open: "reject", cursor, sent: false }));
      return stay(hasRunbook ? withNav(view, { open: "runbook", cursor, step: 0 }) : view);
    case "double_tap":
      return stay(hasRunbook ? withNav(view, { open: "runbook", cursor, step: 0 }) : view);
    case "hold_start":
    case "hold_end":
      return stay(view);
  }
}

function readyInput(view: ViewOf<"ready">, event: InputEvent, now: number): Nav {
  const nav = view.nav;
  const back = withNav(view, { open: "cockpit", cursor: nav.cursor });
  const id = view.incident.incidentId;
  switch (nav.open) {
    case "cockpit":
      return cockpitInput(view, event);
    case "accept":
      switch (event.type) {
        case "hold_start":
          if (nav.hold.kind === "sent") return stay(view);
          return stay(withNav(view, { ...nav, hold: { kind: "holding", since: now } }));
        case "hold_end":
          // The threshold fires from ticks, so a hold still marked "holding" here ended early.
          if (nav.hold.kind !== "holding") return stay(view);
          return stay(withNav(view, { ...nav, hold: { kind: "released_early" } }));
        default:
          return stay(back);
      }
    case "reject":
      switch (event.type) {
        case "tap":
          if (nav.sent) return stay(view);
          return {
            view: withNav(view, { ...nav, sent: true }),
            effects: [{ type: "send", message: { type: "REJECT_FIX", incidentId: id } }],
          };
        case "scroll_up":
        case "scroll_down":
        case "double_tap":
          return stay(back);
        default:
          return stay(view);
      }
    case "runbook": {
      const runbook = view.incident.diagnosis.matchedRunbook;
      if (runbook === undefined) return stay(back);
      const last = runbook.steps.length - 1;
      switch (event.type) {
        case "scroll_up":
          return stay(withNav(view, { ...nav, step: Math.max(0, nav.step - 1) }));
        case "scroll_down":
          return stay(withNav(view, { ...nav, step: Math.min(last, nav.step + 1) }));
        case "tap":
          return {
            view,
            effects: [
              {
                type: "send",
                message: {
                  type: "RUNBOOK_STEP_CHECK",
                  incidentId: id,
                  stepIndex: nav.step,
                  checked: !runbook.checkedSteps.includes(nav.step),
                },
              },
            ],
          };
        case "double_tap":
          return stay(back);
        default:
          return stay(view);
      }
    }
  }
}

function undoInput(view: ViewOf<"undo_window">, event: InputEvent): Nav {
  if (event.type === "hold_start" || event.type === "hold_end") return stay(view);
  if (view.nav.undoSent) return stay(view);
  return {
    view: { ...view, nav: { undoSent: true } },
    effects: [
      { type: "send", message: { type: "UNDO_ACCEPT", incidentId: view.incident.incidentId } },
    ],
  };
}

function closedInput(view: View, event: InputEvent): Nav {
  return event.type === "tap" ? { view, effects: [SYNC] } : stay(view);
}

type IncidentInput = { [P in Phase]: (view: ViewOf<P>, event: InputEvent, now: number) => Nav };

const incidentInput: IncidentInput = {
  triaging: stay,
  ready: readyInput,
  tweaking: stay,
  undo_window: undoInput,
  executing: stay,
  resolved: closedInput,
  escalated: closedInput,
  failed: closedInput,
};

/** What one ring or temple input does on the screen the view is showing. */
export function navigate(view: View, event: InputEvent, now: number): Nav {
  if (view.phase === "standby") {
    switch (event.type) {
      case "tap":
        return { view, effects: [SYNC] };
      case "double_tap":
        return { view, effects: [{ type: "exit" }] };
      default:
        return stay(view);
    }
  }
  // TypeScript cannot correlate the phase with its handler through the index, so it is widened.
  const handler = incidentInput[view.phase] as (v: View, e: InputEvent, now: number) => Nav;
  return handler(view, event, now);
}

/** Sends ACCEPT_FIX once a hold that started on the accept confirm reaches the threshold. */
export function advanceHold(view: View, now: number): Nav {
  if (view.phase !== "ready" || view.nav.open !== "accept") return stay(view);
  const { hold } = view.nav;
  if (hold.kind !== "holding" || now - hold.since < HOLD_TO_ACCEPT_MS) return stay(view);
  return {
    view: withNav(view, { ...view.nav, hold: { kind: "sent" } }),
    effects: [
      { type: "send", message: { type: "ACCEPT_FIX", incidentId: view.incident.incidentId } },
    ],
  };
}

/** A rejected command leaves the screen where it was, ready to try again. */
export function afterServerError(view: View): View {
  switch (view.phase) {
    case "ready": {
      const nav = view.nav;
      if (nav.open === "accept" && nav.hold.kind === "sent") {
        return withNav(view, { ...nav, hold: { kind: "idle" } });
      }
      if (nav.open === "reject" && nav.sent) return withNav(view, { ...nav, sent: false });
      return view;
    }
    case "undo_window":
      return { ...view, nav: { undoSent: false } };
    default:
      return view;
  }
}
