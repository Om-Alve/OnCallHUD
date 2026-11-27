import { acceptable, type ClientMessage, type Incident } from "@oncall-hud/protocol/v2";

export type CommandType = Exclude<ClientMessage["type"], "SYNC">;

/** Shown when a command names an incident that is not open, e.g. one just closed. */
export const NOT_ACTIVE = "That incident is no longer active.";

const AGAIN = "That did not work. Try again.";

function reviseRefusal(incident: Incident): string {
  const stage = incident.stage;
  if (stage.phase !== "ready") return AGAIN;
  switch (stage.fix?.status) {
    case undefined:
      return "There is no fix to revise. A revert is not revised.";
    case "revising":
      return "Claude is still revising the fix. Wait for the new card.";
    case "retesting":
      return "The fix is re-testing. Wait for it.";
    default:
      return AGAIN;
  }
}

/**
 * What the lens shows when a command is refused, by the phase the incident is in. An accept is
 * refused for exactly the reason `acceptable` gives, so the lens and the server agree.
 */
export function refusal(command: ClientMessage, incident: Incident): string {
  if (command.type === "ACCEPT") {
    const verdict = acceptable(incident, command.proposal);
    return verdict.ok ? AGAIN : verdict.reason;
  }
  const type: CommandType | "SYNC" = command.type;
  const phase = incident.stage.phase;
  switch (phase) {
    case "queued":
      return "Waiting for a free agent. Nothing to act on yet.";
    case "diagnosing":
      return "Claude is still diagnosing. Wait for the fix card.";
    case "ready":
      if (type === "UNDO_ACCEPT") return "Nothing to undo. Nothing was accepted.";
      if (type === "RUNBOOK_STEP_CHECK") return "That runbook step does not exist.";
      if (type === "TWEAK_TEXT" || type === "VOICE_TWEAK") return reviseRefusal(incident);
      return AGAIN;
    case "undo_window":
      if (type === "REJECT") return "About to merge. Undo first to reject it.";
      if (type === "RUNBOOK_STEP_CHECK") return "That runbook step does not exist.";
      return "About to merge. Undo first to change it.";
    case "merging":
      if (type === "UNDO_ACCEPT") return "Too late to undo. Already merging.";
      if (type === "RUNBOOK_STEP_CHECK") return "That runbook step does not exist.";
      return "Merging. Wait for the result.";
    case "watching":
      if (type === "RUNBOOK_STEP_CHECK") return "That runbook step does not exist.";
      return "Merged. Watching the error rate; nothing to do.";
    case "regressed":
      if (type === "UNDO_ACCEPT") return "Nothing to undo. Nothing was accepted.";
      if (type === "RUNBOOK_STEP_CHECK") return "That runbook step does not exist.";
      if (type === "TWEAK_TEXT" || type === "VOICE_TWEAK") return "A rollback is not revised.";
      return AGAIN;
    case "resolved":
    case "escalated":
    case "failed":
      return NOT_ACTIVE;
  }
}
