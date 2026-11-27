import {
  acceptable,
  type BoardMessage,
  type Incident,
  type IncidentIn,
  type MatchedRunbook,
  type OpenPhase,
  type Phase,
  type Proposal,
  type ProposalKind,
  type PullRequestDetail,
  type RecentIncident,
} from "@oncall-hud/protocol";

function inPhase<P extends Phase>(incident: Incident, phase: P): incident is IncidentIn<P> {
  return incident.stage.phase === phase;
}

/** The cockpit's menu. `fix` reads ACCEPT when it is the only proposal, `reject` reads KEEP on a
 * regression. */
export type MenuItem = "fix" | "revert" | "rollback" | "voice" | "reject" | "runbook";

export type Hold =
  | { kind: "idle" }
  | { kind: "holding"; since: number }
  | { kind: "released_early" }
  | { kind: "sent" };

/**
 * Voice input on the voice screen. The microphone is open exactly while the state is "recording".
 * "transcribing" waits for the TRANSCRIPT of the take it names, or an ERROR. "review" shows the
 * words as the server heard them and sends nothing until the wearer taps. "sending" waits for the
 * board to show the fix revising, or an ERROR.
 */
export type Voice =
  | { kind: "idle" }
  | { kind: "recording"; since: number; level: number }
  | { kind: "transcribing"; since: number; take: number; heldMs: number }
  | { kind: "review"; transcript: string }
  | { kind: "sending"; since: number; transcript: string };

/** The cockpit's cursor survives every sub-screen, so closing one lands where the wearer left it.
 * `hint` says what just happened (a refused accept, a voice slip) until the next input. The accept
 * confirm and the PR screen hold the proposal and the PR head they show: the hold sends that head. */
export type CardNav =
  | { open: "cockpit"; cursor: MenuItem; hint?: string }
  | { open: "voice"; cursor: MenuItem; voice: Voice }
  | { open: "accept"; cursor: MenuItem; proposal: ProposalKind; headSha: string; hold: Hold }
  | { open: "reject"; cursor: MenuItem; sent: boolean }
  | { open: "runbook"; cursor: MenuItem; step: number }
  | { open: "pr"; cursor: MenuItem; proposal: ProposalKind; headSha: string; line: number };

/**
 * The wearer's local state for each open phase. Indexing it with a phase that has no entry is a
 * type error, so a phase added to the protocol does not compile until it is given one here.
 */
interface NavByPhase {
  queued: null;
  diagnosing: null;
  ready: CardNav;
  undo_window: { undoSent: boolean };
  merging: null;
  watching: null;
  regressed: CardNav;
}

/** The focused incident as the latest board has it, with the navigation that belongs to its
 * phase, so a board for another phase cannot carry the old navigation along. */
export type OpenCard = {
  [P in OpenPhase]: { phase: P; incident: IncidentIn<P>; nav: NavByPhase[P] };
}[OpenPhase];

export type CardOf<P extends OpenPhase> = Extract<OpenCard, { phase: P }>;

/** A focused incident that has closed: it stays until a tap, drawn from the board's `recent`. */
type ClosedCard = { phase: "closed"; recent: RecentIncident };

export type Card = OpenCard | ClosedCard;

export interface Lens {
  /** The card shown; null shows the inbox, or standby when nothing is open. */
  focus: Card | null;
  /** The incident under the inbox cursor; null means the first row. */
  inboxCursor: string | null;
  /** Open incidents that have appeared on the inbox screen. */
  seen: ReadonlySet<string>;
}

export const initialLens: Lens = { focus: null, inboxCursor: null, seen: new Set() };

const PR_CHANGED = "The PR changed since the lens showed it";

export type DecisionIncident = IncidentIn<"ready"> | IncidentIn<"regressed">;

export function menuFor(incident: DecisionIncident): MenuItem[] {
  const stage = incident.stage;
  if (stage.phase === "regressed") return ["rollback", "reject"];
  const menu: MenuItem[] = [];
  if (stage.fix !== undefined) menu.push("fix");
  if (stage.revert !== undefined) menu.push("revert");
  if (stage.fix !== undefined) menu.push("voice");
  menu.push("reject");
  if (incident.runbook !== undefined) menu.push("runbook");
  return menu;
}

/** The proposal a menu item accepts, or null for the others. */
export function proposalOf(item: MenuItem): ProposalKind | null {
  return item === "fix" || item === "revert" || item === "rollback" ? item : null;
}

/** The proposal the right-hand panel shows: the one under the cursor, else the fix, which is what
 * voice revises. */
export function shownProposal(incident: DecisionIncident, cursor: MenuItem): ProposalKind {
  if (incident.stage.phase === "regressed") return "rollback";
  const kind = proposalOf(cursor);
  if (kind !== null) return kind;
  return incident.stage.fix !== undefined ? "fix" : "revert";
}

/** The proposal in a slot, tested or not; null while a revert or rollback has no PR yet. */
export function slotProposal(incident: DecisionIncident, kind: ProposalKind): Proposal | null {
  const stage = incident.stage;
  const slot =
    stage.phase === "regressed"
      ? kind === "rollback"
        ? stage.rollback
        : undefined
      : kind === "fix"
        ? stage.fix
        : kind === "revert"
          ? stage.revert
          : undefined;
  if (slot === undefined || slot.status === "preparing") return null;
  return slot.proposal ?? null;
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

function carryCard(nav: CardNav, incident: DecisionIncident, before: DecisionIncident): CardNav {
  const menu = menuFor(incident);
  const cursor = menu.includes(nav.cursor) ? nav.cursor : (menu[0] ?? "reject");
  switch (nav.open) {
    case "cockpit": {
      // A hint answers the card as it was: once the card changes it may no longer be true (a
      // refused accept whose re-test has since passed), and the card's own hint takes over.
      if (nav.hint === undefined || sameStage(incident, before)) return { ...nav, cursor };
      return { open: "cockpit", cursor };
    }
    case "runbook": {
      const runbook = incident.runbook;
      if (runbook === undefined || runbook.steps.length === 0) return { open: "cockpit", cursor };
      return { ...nav, cursor, step: Math.min(nav.step, runbook.steps.length - 1) };
    }
    case "voice": {
      const stage = incident.stage;
      if (stage.phase !== "ready" || stage.fix === undefined) return { open: "cockpit", cursor };
      // The server took the confirmed words: the card shows the revision from here.
      if (nav.voice.kind === "sending" && stage.fix.status === "revising") {
        return { open: "cockpit", cursor };
      }
      return { ...nav, cursor };
    }
    case "accept":
    case "pr": {
      // The confirm only ever shows what may be accepted now, at the head it was opened on.
      const verdict = acceptable(incident, nav.proposal);
      if (!verdict.ok) return { open: "cockpit", cursor, hint: `× ${verdict.reason}` };
      if (verdict.proposal.pullRequest.headSha !== nav.headSha) {
        return { open: "cockpit", cursor, hint: `× ${PR_CHANGED}` };
      }
      if (nav.open === "pr") {
        const detail = verdict.proposal.pullRequest.detail;
        if (detail === undefined) {
          const { line: _line, ...rest } = nav;
          return { ...rest, open: "accept", cursor, hold: { kind: "idle" } };
        }
        return { ...nav, cursor, line: Math.min(nav.line, lastPrLine(detail)) };
      }
      return { ...nav, cursor };
    }
    default:
      return { ...nav, cursor };
  }
}

function freshCardNav(incident: DecisionIncident): CardNav {
  return { open: "cockpit", cursor: menuFor(incident)[0] ?? "reject" };
}

/** Whether two versions of an incident show the same stage; boards arrive as new objects. */
export function sameStage(a: Incident, b: Incident): boolean {
  return a.stage === b.stage || JSON.stringify(a.stage) === JSON.stringify(b.stage);
}

interface NavRule<P extends OpenPhase> {
  fresh(incident: IncidentIn<P>): NavByPhase[P];
  /** The navigation to keep when a newer board has the same incident still in this phase;
   * `before` is the incident as the card showed it. */
  carry(nav: NavByPhase[P], incident: IncidentIn<P>, before: IncidentIn<P>): NavByPhase[P];
}

const keep = <T>(nav: T): T => nav;

const navRules: { [P in OpenPhase]: NavRule<P> } = {
  queued: { fresh: () => null, carry: keep },
  diagnosing: { fresh: () => null, carry: keep },
  ready: { fresh: freshCardNav, carry: carryCard },
  undo_window: { fresh: () => ({ undoSent: false }), carry: keep },
  merging: { fresh: () => null, carry: keep },
  watching: { fresh: () => null, carry: keep },
  regressed: { fresh: freshCardNav, carry: carryCard },
};

/** The card for an open incident, keeping the navigation of `previous` when it shows the same
 * incident in the same phase. */
export function openCard(incident: Incident, previous: Card | null): OpenCard {
  const phase = incident.stage.phase as OpenPhase;
  const rule = navRules[phase] as NavRule<OpenPhase>;
  const same =
    previous !== null &&
    previous.phase === phase &&
    previous.incident.incidentId === incident.incidentId;
  const nav = same
    ? rule.carry(
        previous.nav as NavByPhase[OpenPhase],
        incident as IncidentIn<OpenPhase>,
        previous.incident as IncidentIn<OpenPhase>,
      )
    : rule.fresh(incident as IncidentIn<OpenPhase>);
  // TypeScript cannot correlate the phase across the union members, so the variant is asserted.
  return { phase, incident, nav } as OpenCard;
}

export function cardId(card: Card): string {
  return card.phase === "closed" ? card.recent.incidentId : card.incident.incidentId;
}

/** The card after a board: the focused incident's own changes show, a closed one stays as its
 * closed card, and one that is gone altogether (a server that lost it) leaves the focus. */
function focusAfter(focus: Card | null, board: BoardMessage): Card | null {
  if (focus === null || focus.phase === "closed") return focus;
  const id = focus.incident.incidentId;
  const open = board.incidents.find((i) => i.incidentId === id);
  if (open !== undefined) return openCard(open, focus);
  const recent = board.recent.find((r) => r.incidentId === id);
  return recent === undefined ? null : { phase: "closed", recent };
}

/** The cursor follows its incident; if that one left the inbox, the cursor takes the row now at
 * the position it had. */
function cursorAfter(
  cursor: string | null,
  previous: BoardMessage | null,
  board: BoardMessage,
): string | null {
  const ids = board.incidents.map((i) => i.incidentId);
  if (cursor === null || ids.includes(cursor)) return cursor;
  const was = previous?.incidents.findIndex((i) => i.incidentId === cursor) ?? -1;
  return ids[Math.min(Math.max(0, was), ids.length - 1)] ?? null;
}

/** The lens after a board arrives. A new alert never moves the focus: it only changes counts. */
export function lensAfterBoard(
  lens: Lens,
  previous: BoardMessage | null,
  board: BoardMessage,
): Lens {
  let focus = focusAfter(lens.focus, board);
  const only = board.incidents.length === 1 ? board.incidents[0] : undefined;
  // An alert on an empty board brings up its card; an incident the wearer already saw in the
  // inbox does not pull them out of it.
  if (focus === null && only !== undefined && !lens.seen.has(only.incidentId)) {
    focus = openCard(only, null);
  }
  return {
    focus,
    inboxCursor: cursorAfter(lens.inboxCursor, previous, board),
    seen: new Set([...lens.seen].filter((id) => board.incidents.some((i) => i.incidentId === id))),
  };
}

/** Rows the inbox shows at once, two lines each; with more, the window scrolls with the cursor. */
export const INBOX_ROWS = 3;

export function inboxCursorIndex(lens: Lens, board: BoardMessage): number {
  const index = board.incidents.findIndex((i) => i.incidentId === lens.inboxCursor);
  return Math.max(0, index);
}

/** The first row shown: the cursor stays in view and the window never shows past the end. */
function inboxStart(cursor: number, total: number): number {
  return Math.max(0, Math.min(cursor - (INBOX_ROWS - 1), total - INBOX_ROWS));
}

/** Marks the rows the inbox is showing as seen. */
export function withSeen(lens: Lens, board: BoardMessage | null): Lens {
  if (lens.focus !== null || board === null || board.incidents.length === 0) return lens;
  const start = inboxStart(inboxCursorIndex(lens, board), board.incidents.length);
  const shown = board.incidents.slice(start, start + INBOX_ROWS).map((i) => i.incidentId);
  if (shown.every((id) => lens.seen.has(id))) return lens;
  return { ...lens, seen: new Set([...lens.seen, ...shown]) };
}

/** The other open incidents for a card's title. */
export interface OthersBadge {
  /** "+4", with " NEW" while any of them has not been on the inbox screen. */
  count: string;
  /** While some are new: the service of the most urgent new one, so the title says what came. */
  newest?: string;
}

/** Null when the focused incident is alone. */
export function othersBadge(lens: Lens, board: BoardMessage | null): OthersBadge | null {
  if (lens.focus === null || board === null) return null;
  const id = cardId(lens.focus);
  const others = board.incidents.filter((i) => i.incidentId !== id);
  if (others.length === 0) return null;
  const newest = others.find((i) => !lens.seen.has(i.incidentId));
  if (newest === undefined) return { count: `+${others.length}` };
  return { count: `+${others.length} NEW`, newest: newest.service };
}

export type ClosedRecent<P extends RecentIncident["stage"]["phase"]> = RecentIncident & {
  stage: Extract<RecentIncident["stage"], { phase: P }>;
};

export type Screen =
  | { id: "standby"; board: BoardMessage | null }
  | { id: "inbox"; board: BoardMessage; cursor: number; start: number }
  | { id: "queued"; incident: IncidentIn<"queued">; board: BoardMessage }
  | { id: "diagnosing"; incident: IncidentIn<"diagnosing"> }
  | {
      id: "cockpit";
      incident: IncidentIn<"ready">;
      menu: MenuItem[];
      cursor: MenuItem;
      hint?: string;
    }
  | {
      id: "regressed";
      incident: IncidentIn<"regressed">;
      menu: MenuItem[];
      cursor: MenuItem;
      hint?: string;
    }
  | { id: "voice"; incident: IncidentIn<"ready">; voice: Voice }
  | {
      id: "accept_confirm";
      incident: DecisionIncident;
      kind: ProposalKind;
      proposal: Proposal;
      hold: Hold;
    }
  | { id: "reject_confirm"; incident: IncidentIn<"ready">; sent: boolean }
  | { id: "keep_confirm"; incident: IncidentIn<"regressed">; sent: boolean }
  | { id: "runbook"; runbook: MatchedRunbook; step: number }
  | { id: "pr_detail"; proposal: Proposal; detail: PullRequestDetail; line: number }
  | { id: "undo"; incident: IncidentIn<"undo_window">; undoSent: boolean }
  | { id: "merging"; incident: IncidentIn<"merging"> }
  | { id: "watching"; incident: IncidentIn<"watching"> }
  | { id: "resolved"; recent: ClosedRecent<"resolved"> }
  | { id: "escalated"; recent: ClosedRecent<"escalated"> }
  | { id: "rolled_back"; recent: ClosedRecent<"escalated"> }
  | { id: "failed"; recent: ClosedRecent<"failed"> };

export type ScreenId = Screen["id"];

function topScreen(incident: DecisionIncident, cursor: MenuItem, hint?: string): Screen {
  const menu = menuFor(incident);
  const base = { menu, cursor, ...(hint === undefined ? {} : { hint }) };
  return inPhase(incident, "regressed")
    ? { id: "regressed", incident, ...base }
    : { id: "cockpit", incident: incident as IncidentIn<"ready">, ...base };
}

function cardScreen(incident: DecisionIncident, nav: CardNav): Screen {
  switch (nav.open) {
    case "cockpit":
      return topScreen(incident, nav.cursor, nav.hint);
    case "voice":
      return inPhase(incident, "ready")
        ? { id: "voice", incident, voice: nav.voice }
        : topScreen(incident, nav.cursor);
    case "accept":
    case "pr": {
      const verdict = acceptable(incident, nav.proposal);
      if (!verdict.ok) return topScreen(incident, nav.cursor);
      const { proposal } = verdict;
      const detail = proposal.pullRequest.detail;
      if (nav.open === "pr" && detail !== undefined) {
        return { id: "pr_detail", proposal, detail, line: nav.line };
      }
      const hold = nav.open === "accept" ? nav.hold : { kind: "idle" as const };
      return { id: "accept_confirm", incident, kind: nav.proposal, proposal, hold };
    }
    case "reject":
      return inPhase(incident, "regressed")
        ? { id: "keep_confirm", incident, sent: nav.sent }
        : { id: "reject_confirm", incident: incident as IncidentIn<"ready">, sent: nav.sent };
    case "runbook": {
      const runbook = incident.runbook;
      if (runbook === undefined) return topScreen(incident, nav.cursor);
      return { id: "runbook", runbook, step: nav.step };
    }
  }
}

function closedScreen(recent: RecentIncident): Screen {
  const stage = recent.stage;
  switch (stage.phase) {
    case "resolved":
      return { id: "resolved", recent: { ...recent, stage } };
    case "escalated":
      return stage.reason === "rolled_back"
        ? { id: "rolled_back", recent: { ...recent, stage } }
        : { id: "escalated", recent: { ...recent, stage } };
    case "failed":
      return { id: "failed", recent: { ...recent, stage } };
  }
}

/** The one place that decides what the lens shows, from the last board and the local state. */
export function decideScreen(lens: Lens, board: BoardMessage | null): Screen {
  const card = lens.focus;
  if (card === null) {
    if (board === null || board.incidents.length === 0) return { id: "standby", board };
    const cursor = inboxCursorIndex(lens, board);
    return { id: "inbox", board, cursor, start: inboxStart(cursor, board.incidents.length) };
  }
  switch (card.phase) {
    case "closed":
      return closedScreen(card.recent);
    case "queued":
      // A queued card only exists while a board holds it.
      return { id: "queued", incident: card.incident, board: board as BoardMessage };
    case "diagnosing":
      return { id: "diagnosing", incident: card.incident };
    case "ready":
    case "regressed":
      return cardScreen(card.incident, card.nav);
    case "undo_window":
      return { id: "undo", incident: card.incident, undoSent: card.nav.undoSent };
    case "merging":
      return { id: "merging", incident: card.incident };
    case "watching":
      return { id: "watching", incident: card.incident };
  }
}

/** The microphone must be open in this view and only in this view. */
export function micOpen(lens: Lens): boolean {
  const card = lens.focus;
  return (
    card !== null &&
    card.phase === "ready" &&
    card.nav.open === "voice" &&
    card.nav.voice.kind === "recording"
  );
}
