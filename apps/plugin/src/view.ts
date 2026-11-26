import type {
  IncidentIn,
  MatchedRunbook,
  Phase,
  PullRequestDetail,
  ServerMessage,
} from "@oncall-hud/protocol";

export type StandbySnapshot = Extract<ServerMessage, { type: "STANDBY" }>;
export type Snapshot = Extract<ServerMessage, { type: "STANDBY" | "INCIDENT_UPDATE" }>;

export type MenuItem = "accept" | "voice" | "reject" | "runbook";

export type Hold =
  | { kind: "idle" }
  | { kind: "holding"; since: number }
  | { kind: "released_early" }
  | { kind: "sent" };

/**
 * Voice input on the voice screen. The microphone is open exactly while the state is "recording";
 * "sending" waits for the server to answer with the tweaking snapshot or an ERROR.
 */
export type Voice =
  | { kind: "idle" }
  | { kind: "recording"; since: number; level: number }
  | { kind: "sending"; since: number; heldMs: number };

/** The cockpit's cursor survives every sub-screen, so closing one lands where the wearer left it.
 * `hint` says what just happened on a sub-screen (a voice slip, no answer) until the next input. */
export type ReadyNav =
  | { open: "cockpit"; cursor: MenuItem; hint?: string }
  | { open: "voice"; cursor: MenuItem; voice: Voice }
  | { open: "accept"; cursor: MenuItem; hold: Hold }
  | { open: "reject"; cursor: MenuItem; sent: boolean }
  | { open: "runbook"; cursor: MenuItem; step: number }
  /** The PR's files and diff, opened from the accept confirm; `line` is the first line shown. */
  | { open: "pr"; cursor: MenuItem; line: number };

/**
 * The wearer's local state for each server phase. Indexing it with a phase that has no entry is a
 * type error, so a phase added to the protocol does not compile until it is given one here.
 */
export interface NavByPhase {
  triaging: null;
  ready: ReadyNav;
  tweaking: null;
  undo_window: { undoSent: boolean };
  executing: null;
  resolved: null;
  escalated: null;
  failed: null;
}

export type IncidentView = {
  [P in Phase]: { phase: P; incident: IncidentIn<P>; nav: NavByPhase[P] };
}[Phase];

/**
 * The last snapshot together with the navigation that belongs to its phase. Navigation lives inside
 * the variant for its phase, so a snapshot for another phase cannot carry the old navigation along.
 */
export type View = { phase: "standby"; standby: StandbySnapshot | null } | IncidentView;

export type ViewOf<P extends Phase> = Extract<IncidentView, { phase: P }>;

export function menuFor(incident: IncidentIn<"ready">): MenuItem[] {
  return incident.diagnosis.matchedRunbook === undefined
    ? ["accept", "voice", "reject"]
    : ["accept", "voice", "reject", "runbook"];
}

/** Lines the PR screen shows at once, and so the furthest it scrolls: the last page starts here. */
export const PR_LINES = 6;

export function lastPrLine(detail: PullRequestDetail): number {
  return Math.max(0, prLineCount(detail) - PR_LINES);
}

/** The diff lines plus one "… N more lines" line when the server left some out. */
export function prLineCount(detail: PullRequestDetail): number {
  return detail.lines.length + (detail.omittedLines > 0 ? 1 : 0);
}

function clampCursor(cursor: MenuItem, incident: IncidentIn<"ready">): MenuItem {
  return menuFor(incident).includes(cursor) ? cursor : "accept";
}

function carryReady(nav: ReadyNav, incident: IncidentIn<"ready">): ReadyNav {
  const cursor = clampCursor(nav.cursor, incident);
  if (nav.open === "runbook") {
    const runbook = incident.diagnosis.matchedRunbook;
    if (runbook === undefined || runbook.steps.length === 0) return { open: "cockpit", cursor };
    return { ...nav, cursor, step: Math.min(nav.step, runbook.steps.length - 1) };
  }
  if (nav.open === "pr") {
    const detail = incident.diagnosis.pullRequest.detail;
    if (detail === undefined) return { open: "accept", cursor, hold: { kind: "idle" } };
    return { ...nav, cursor, line: Math.min(nav.line, lastPrLine(detail)) };
  }
  return { ...nav, cursor };
}

interface NavRule<P extends Phase> {
  fresh(incident: IncidentIn<P>): NavByPhase[P];
  /** The navigation to keep when a newer snapshot of the same incident stays in this phase. */
  carry(nav: NavByPhase[P], incident: IncidentIn<P>): NavByPhase[P];
}

const keep = <T>(nav: T): T => nav;

const navRules: { [P in Phase]: NavRule<P> } = {
  triaging: { fresh: () => null, carry: keep },
  ready: { fresh: () => ({ open: "cockpit", cursor: "accept" }), carry: carryReady },
  tweaking: { fresh: () => null, carry: keep },
  undo_window: { fresh: () => ({ undoSent: false }), carry: keep },
  executing: { fresh: () => null, carry: keep },
  resolved: { fresh: () => null, carry: keep },
  escalated: { fresh: () => null, carry: keep },
  failed: { fresh: () => null, carry: keep },
};

function incidentView<P extends Phase>(incident: IncidentIn<P>, previous: View): IncidentView {
  const rule = navRules[incident.phase as P];
  const same =
    previous.phase === incident.phase && previous.incident.incidentId === incident.incidentId;
  const nav = same ? rule.carry(previous.nav as NavByPhase[P], incident) : rule.fresh(incident);
  // TypeScript cannot correlate P across the union members, so the assembled variant is asserted.
  return { phase: incident.phase, incident, nav } as IncidentView;
}

/** The view after a snapshot arrives: the snapshot's phase decides, local navigation only carries
 * over when the same incident is still in the same phase. */
export function viewFor(previous: View, snapshot: Snapshot): View {
  if (snapshot.type === "STANDBY") return { phase: "standby", standby: snapshot };
  return incidentView(snapshot.incident, previous);
}

export const initialView: View = { phase: "standby", standby: null };

export type Screen =
  | { id: "standby"; standby: StandbySnapshot | null }
  | { id: "diagnosing"; incident: IncidentIn<"triaging"> }
  | {
      id: "cockpit";
      incident: IncidentIn<"ready">;
      menu: MenuItem[];
      cursor: MenuItem;
      hint?: string;
    }
  | { id: "voice"; incident: IncidentIn<"ready">; voice: Voice }
  | { id: "accept_confirm"; incident: IncidentIn<"ready">; hold: Hold }
  | { id: "reject_confirm"; incident: IncidentIn<"ready">; sent: boolean }
  | { id: "runbook"; incident: IncidentIn<"ready">; runbook: MatchedRunbook; step: number }
  | { id: "pr_detail"; incident: IncidentIn<"ready">; detail: PullRequestDetail; line: number }
  | { id: "revising"; incident: IncidentIn<"tweaking"> }
  | { id: "undo"; incident: IncidentIn<"undo_window">; undoSent: boolean }
  | { id: "merging"; incident: IncidentIn<"executing"> }
  | { id: "resolved"; incident: IncidentIn<"resolved"> }
  | { id: "escalated"; incident: IncidentIn<"escalated"> }
  | { id: "failed"; incident: IncidentIn<"failed"> };

export type ScreenId = Screen["id"];

function readyScreen(incident: IncidentIn<"ready">, nav: ReadyNav): Screen {
  switch (nav.open) {
    case "cockpit": {
      const screen = {
        id: "cockpit" as const,
        incident,
        menu: menuFor(incident),
        cursor: nav.cursor,
      };
      return nav.hint === undefined ? screen : { ...screen, hint: nav.hint };
    }
    case "voice":
      return { id: "voice", incident, voice: nav.voice };
    case "accept":
      return { id: "accept_confirm", incident, hold: nav.hold };
    case "reject":
      return { id: "reject_confirm", incident, sent: nav.sent };
    case "runbook": {
      const runbook = incident.diagnosis.matchedRunbook;
      if (runbook === undefined) {
        return { id: "cockpit", incident, menu: menuFor(incident), cursor: nav.cursor };
      }
      return { id: "runbook", incident, runbook, step: nav.step };
    }
    case "pr": {
      const detail = incident.diagnosis.pullRequest.detail;
      if (detail === undefined) return { id: "accept_confirm", incident, hold: { kind: "idle" } };
      return { id: "pr_detail", incident, detail, line: nav.line };
    }
  }
}

/** The one place that decides what the lens shows, from the last snapshot and the local state. */
export function decideScreen(view: View): Screen {
  switch (view.phase) {
    case "standby":
      return { id: "standby", standby: view.standby };
    case "triaging":
      return { id: "diagnosing", incident: view.incident };
    case "ready":
      return readyScreen(view.incident, view.nav);
    case "tweaking":
      return { id: "revising", incident: view.incident };
    case "undo_window":
      return { id: "undo", incident: view.incident, undoSent: view.nav.undoSent };
    case "executing":
      return { id: "merging", incident: view.incident };
    case "resolved":
      return { id: "resolved", incident: view.incident };
    case "escalated":
      return { id: "escalated", incident: view.incident };
    case "failed":
      return { id: "failed", incident: view.incident };
  }
}

/** The microphone must be open in this view and only in this view. */
export function micOpen(view: View): boolean {
  return view.phase === "ready" && view.nav.open === "voice" && view.nav.voice.kind === "recording";
}
