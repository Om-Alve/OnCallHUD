import {
  acceptable,
  type BoardMessage,
  type ClientMessage,
  HOLD_TO_ACCEPT_MS,
} from "@oncall-hud/protocol";
import type { Effect, InputEvent } from "./state";
import {
  type Card,
  type CardNav,
  type CardOf,
  cardId,
  inboxCursorIndex,
  type Lens,
  lastPrLine,
  menuFor,
  openCard,
  PR_LINES,
  proposalOf,
  slotProposal,
} from "./view";
import { startRecording, toCockpit, voiceInput } from "./voice";

export interface Nav {
  lens: Lens;
  effects: Effect[];
}

type DecisionCard = CardOf<"ready"> | CardOf<"regressed">;

const SYNC: Effect = { type: "send", message: { type: "SYNC" } };
const send = (message: ClientMessage): Effect => ({ type: "send", message });

function withNav(card: DecisionCard, nav: CardNav): DecisionCard {
  return { ...card, nav } as DecisionCard;
}

function moveCursor(card: DecisionCard, delta: number): CardNav {
  const menu = menuFor(card.incident);
  const index = Math.max(0, menu.indexOf(card.nav.cursor));
  const next = Math.min(menu.length - 1, Math.max(0, index + delta));
  return { open: "cockpit", cursor: menu[next] ?? card.nav.cursor };
}

/** Opens the accept confirm for the proposal under the cursor, or says on the cockpit why not, in
 * the protocol's words, which are also the server's. */
function openAccept(card: DecisionCard): DecisionCard {
  const { cursor } = card.nav;
  const kind = proposalOf(cursor);
  if (kind === null) return card;
  const verdict = acceptable(card.incident, kind);
  if (!verdict.ok) return withNav(card, { open: "cockpit", cursor, hint: `× ${verdict.reason}` });
  const headSha = verdict.proposal.pullRequest.headSha;
  return withNav(card, { open: "accept", cursor, proposal: kind, headSha, hold: { kind: "idle" } });
}

/** Hold-to-speak, for a fix that can take a revision; anything else says why it cannot. */
function holdOnCockpit(card: DecisionCard, now: number): DecisionCard {
  if (card.phase !== "ready") return card;
  const fix = card.incident.stage.fix;
  if (fix === undefined) return card;
  if (fix.status === "tested" || fix.status === "failed") return startRecording(card, now);
  const verdict = acceptable(card.incident, "fix");
  const reason = verdict.ok ? "The fix is busy" : verdict.reason;
  return withNav(card, { open: "cockpit", cursor: card.nav.cursor, hint: `× ${reason}` });
}

type CardStep = { card: Card | null; effects: Effect[] };
const stay = (card: Card | null): CardStep => ({ card, effects: [] });
/** Leaving a card for the inbox discards its sub-screen state. */
const INBOX: CardStep = { card: null, effects: [] };

function cockpitInput(shown: DecisionCard, event: InputEvent, now: number): CardStep {
  // The release of a hold that ended elsewhere (a slip, a dropped socket) is not new input.
  if (event.type === "hold_end") return stay(shown);
  // Any other input answers the hint the last attempt left on the cockpit.
  const card = withNav(shown, { open: "cockpit", cursor: shown.nav.cursor });
  const { cursor } = card.nav;
  switch (event.type) {
    case "scroll_up":
      return stay(withNav(card, moveCursor(card, -1)));
    case "scroll_down":
      return stay(withNav(card, moveCursor(card, 1)));
    case "tap":
      switch (cursor) {
        case "fix":
        case "revert":
        case "rollback":
          return stay(openAccept(card));
        case "reject":
          return stay(withNav(card, { open: "reject", cursor, sent: false }));
        case "voice":
          return stay(withNav(card, { open: "voice", cursor, voice: { kind: "idle" } }));
        case "runbook":
          return stay(
            card.incident.runbook === undefined
              ? card
              : withNav(card, { open: "runbook", cursor, step: 0 }),
          );
      }
      return stay(card);
    case "double_tap":
      return INBOX;
    case "hold_start":
      // The cockpit's hold is voice; the 2-second accept hold lives on the confirm.
      return stay(holdOnCockpit(card, now));
  }
}

function acceptInput(
  card: DecisionCard,
  nav: Extract<CardNav, { open: "accept" }>,
  event: InputEvent,
  now: number,
): CardStep {
  const back = withNav(card, { open: "cockpit", cursor: nav.cursor });
  switch (event.type) {
    case "hold_start":
      if (nav.hold.kind === "sent") return stay(card);
      return stay(withNav(card, { ...nav, hold: { kind: "holding", since: now } }));
    case "hold_end":
      // The threshold fires from ticks, so a hold still marked "holding" here ended early.
      if (nav.hold.kind !== "holding") return stay(card);
      return stay(withNav(card, { ...nav, hold: { kind: "released_early" } }));
    case "double_tap": {
      const detail = slotProposal(card.incident, nav.proposal)?.pullRequest.detail;
      if (nav.hold.kind === "sent" || detail === undefined) return stay(back);
      const { hold: _hold, ...rest } = nav;
      return stay(withNav(card, { ...rest, open: "pr", line: 0 }));
    }
    default:
      return stay(back);
  }
}

function cardInput(card: DecisionCard, event: InputEvent, now: number): CardStep {
  const nav = card.nav;
  const back = withNav(card, { open: "cockpit", cursor: nav.cursor });
  const id = card.incident.incidentId;
  switch (nav.open) {
    case "cockpit":
      return cockpitInput(card, event, now);
    case "voice": {
      if (card.phase !== "ready") return stay(back);
      return voiceInput(card, nav.voice, event, now);
    }
    case "accept":
      return acceptInput(card, nav, event, now);
    case "pr": {
      const detail = slotProposal(card.incident, nav.proposal)?.pullRequest.detail;
      const { line: _line, ...rest } = nav;
      const confirm = withNav(card, { ...rest, open: "accept", hold: { kind: "idle" } });
      if (detail === undefined) return stay(confirm);
      // A page at a time, keeping two lines of the previous page for context.
      const page = PR_LINES - 2;
      switch (event.type) {
        case "scroll_up":
          return stay(withNav(card, { ...nav, line: Math.max(0, nav.line - page) }));
        case "scroll_down":
          return stay(
            withNav(card, { ...nav, line: Math.min(lastPrLine(detail), nav.line + page) }),
          );
        case "tap":
        case "double_tap":
          return stay(confirm);
        default:
          return stay(card);
      }
    }
    case "reject":
      switch (event.type) {
        case "tap":
          if (nav.sent) return stay(card);
          return {
            card: withNav(card, { ...nav, sent: true }),
            effects: [send({ type: "REJECT", incidentId: id })],
          };
        case "scroll_up":
        case "scroll_down":
        case "double_tap":
          return stay(back);
        default:
          return stay(card);
      }
    case "runbook": {
      const runbook = card.incident.runbook;
      if (runbook === undefined) return stay(back);
      const last = runbook.steps.length - 1;
      switch (event.type) {
        case "scroll_up":
          return stay(withNav(card, { ...nav, step: Math.max(0, nav.step - 1) }));
        case "scroll_down":
          return stay(withNav(card, { ...nav, step: Math.min(last, nav.step + 1) }));
        case "tap":
          return {
            card,
            effects: [
              send({
                type: "RUNBOOK_STEP_CHECK",
                incidentId: id,
                stepIndex: nav.step,
                checked: !runbook.checkedSteps.includes(nav.step),
              }),
            ],
          };
        case "double_tap":
          return stay(back);
        default:
          return stay(card);
      }
    }
  }
}

function undoInput(card: CardOf<"undo_window">, event: InputEvent): CardStep {
  if (event.type === "hold_start" || event.type === "hold_end") return stay(card);
  if (card.nav.undoSent) return stay(card);
  return {
    card: { ...card, nav: { undoSent: true } },
    effects: [send({ type: "UNDO_ACCEPT", incidentId: card.incident.incidentId })],
  };
}

/** Cards with nothing to decide: a tap or double tap goes to the inbox, the rest does nothing. */
function passiveInput(card: Card, event: InputEvent): CardStep {
  return event.type === "tap" || event.type === "double_tap" ? INBOX : stay(card);
}

function focusInput(card: Card, event: InputEvent, now: number): CardStep {
  switch (card.phase) {
    case "ready":
    case "regressed":
      return cardInput(card, event, now);
    case "undo_window":
      return undoInput(card, event);
    case "closed":
    case "queued":
    case "diagnosing":
    case "merging":
    case "watching":
      return passiveInput(card, event);
  }
}

function inboxInput(lens: Lens, board: BoardMessage, event: InputEvent): Nav {
  const rows = board.incidents;
  const index = inboxCursorIndex(lens, board);
  const moveTo = (i: number): Nav => ({
    lens: {
      ...lens,
      inboxCursor: rows[Math.max(0, Math.min(rows.length - 1, i))]?.incidentId ?? null,
    },
    effects: [],
  });
  switch (event.type) {
    case "scroll_up":
      return moveTo(index - 1);
    case "scroll_down":
      return moveTo(index + 1);
    case "tap": {
      const incident = rows[index];
      if (incident === undefined) return { lens, effects: [] };
      return {
        lens: { ...lens, focus: openCard(incident, null), inboxCursor: incident.incidentId },
        effects: [],
      };
    }
    // Holds never act on the inbox, so a hold that slips across a screen change accepts nothing.
    default:
      return { lens, effects: [] };
  }
}

/** What one ring or temple input does on the screen the lens is showing. */
export function navigate(
  lens: Lens,
  board: BoardMessage | null,
  event: InputEvent,
  now: number,
): Nav {
  const card = lens.focus;
  if (card === null) {
    if (board !== null && board.incidents.length > 0) return inboxInput(lens, board, event);
    switch (event.type) {
      case "tap":
        return { lens, effects: [SYNC] };
      case "double_tap":
        return { lens, effects: [{ type: "exit" }] };
      default:
        return { lens, effects: [] };
    }
  }
  const step = focusInput(card, event, now);
  // The inbox opens with its cursor on the card the wearer left.
  const inboxCursor = step.card === null ? cardId(card) : lens.inboxCursor;
  return { lens: { ...lens, focus: step.card, inboxCursor }, effects: step.effects };
}

/** Sends ACCEPT once a hold that started on the accept confirm reaches the threshold, naming the
 * proposal and the PR head the confirm showed. */
export function advanceHold(lens: Lens, now: number): Nav {
  const card = lens.focus;
  if (card === null || (card.phase !== "ready" && card.phase !== "regressed")) {
    return { lens, effects: [] };
  }
  const nav = card.nav;
  if (nav.open !== "accept") return { lens, effects: [] };
  if (nav.hold.kind !== "holding" || now - nav.hold.since < HOLD_TO_ACCEPT_MS) {
    return { lens, effects: [] };
  }
  return {
    lens: { ...lens, focus: withNav(card, { ...nav, hold: { kind: "sent" } }) },
    effects: [
      send({
        type: "ACCEPT",
        incidentId: card.incident.incidentId,
        proposal: nav.proposal,
        headSha: nav.headSha,
      }),
    ],
  };
}

/** A refused command leaves the screen where it was, ready to try again. */
export function afterServerError(lens: Lens): Lens {
  const card = lens.focus;
  if (card === null) return lens;
  switch (card.phase) {
    case "ready":
    case "regressed": {
      const nav = card.nav;
      if (nav.open === "accept" && nav.hold.kind === "sent") {
        return { ...lens, focus: withNav(card, { ...nav, hold: { kind: "idle" } }) };
      }
      if (nav.open === "reject" && nav.sent) {
        return { ...lens, focus: withNav(card, { ...nav, sent: false }) };
      }
      // The ERROR itself ("Didn't catch that…") is what the cockpit then shows.
      if (
        card.phase === "ready" &&
        nav.open === "voice" &&
        (nav.voice.kind === "transcribing" || nav.voice.kind === "sending")
      ) {
        return { ...lens, focus: toCockpit(card) };
      }
      return lens;
    }
    case "undo_window":
      return { ...lens, focus: { ...card, nav: { undoSent: false } } };
    default:
      return lens;
  }
}

/** A hold in progress when the socket drops is cancelled: its ACCEPT could not go out. */
export function holdAfterSocketLoss(lens: Lens): Lens {
  const card = lens.focus;
  if (card === null || (card.phase !== "ready" && card.phase !== "regressed")) return lens;
  const nav = card.nav;
  if (nav.open !== "accept" || nav.hold.kind !== "holding") return lens;
  return { ...lens, focus: withNav(card, { ...nav, hold: { kind: "idle" } }) };
}
