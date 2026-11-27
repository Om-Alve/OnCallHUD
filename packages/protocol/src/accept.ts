import {
  type Incident,
  type Proposal,
  type ProposalKind,
  type Slot,
  testsPassed,
} from "./incident";

export type Acceptability = { ok: true; proposal: Proposal } | { ok: false; reason: string };

/** Lens-safe reasons, short enough for the cockpit's hint line. */
export const NOT_ACCEPTABLE = {
  nothingYet: "Nothing to accept yet",
  alreadyAccepted: "Already accepted",
  closed: "This incident is closed",
  noFix: "No fix for this incident",
  noRevert: "No revert for this incident",
  noRollback: "Nothing to roll back",
  preparing: "Still preparing and testing",
  revising: "The fix is being revised",
  retestingAfter: (incidentId: string) => `Re-testing: ${incidentId} merged first`,
  retesting: "Re-testing on the new main",
  testsFailing: "Not every test passed",
  failed: (reason: string) => `Failed: ${reason}`,
} as const;

function slotFor(incident: Incident, kind: ProposalKind): Slot | string {
  const stage = incident.stage;
  switch (stage.phase) {
    case "queued":
    case "diagnosing":
      return NOT_ACCEPTABLE.nothingYet;
    case "undo_window":
    case "merging":
      return NOT_ACCEPTABLE.alreadyAccepted;
    case "resolved":
    case "escalated":
    case "failed":
      return NOT_ACCEPTABLE.closed;
    case "watching":
      return NOT_ACCEPTABLE.noRollback;
    case "ready":
      if (kind === "rollback") return NOT_ACCEPTABLE.noRollback;
      if (kind === "fix") return stage.fix ?? NOT_ACCEPTABLE.noFix;
      return stage.revert ?? NOT_ACCEPTABLE.noRevert;
    case "regressed":
      return kind === "rollback" ? stage.rollback : NOT_ACCEPTABLE.alreadyAccepted;
  }
}

/**
 * Whether the engineer may accept this proposal now, and if not, the reason the lens shows in
 * place of the accept. The server refuses an accept for the same reason, so both always agree.
 */
export function acceptable(incident: Incident, kind: ProposalKind): Acceptability {
  const slot = slotFor(incident, kind);
  if (typeof slot === "string") return { ok: false, reason: slot };
  switch (slot.status) {
    case "preparing":
      return { ok: false, reason: NOT_ACCEPTABLE.preparing };
    case "revising":
      return { ok: false, reason: NOT_ACCEPTABLE.revising };
    case "retesting":
      return {
        ok: false,
        reason:
          slot.mergedBy === undefined
            ? NOT_ACCEPTABLE.retesting
            : NOT_ACCEPTABLE.retestingAfter(slot.mergedBy),
      };
    case "failed":
      return { ok: false, reason: NOT_ACCEPTABLE.failed(slot.reason) };
    case "tested": {
      if (!testsPassed(slot.proposal.tests)) {
        return { ok: false, reason: NOT_ACCEPTABLE.testsFailing };
      }
      return { ok: true, proposal: slot.proposal };
    }
  }
}
