import type { ClientMessage, Phase } from "@oncall-hud/protocol";

export type CommandType = Exclude<ClientMessage["type"], "SYNC">;
type ActivePhase = Exclude<Phase, "resolved" | "escalated" | "failed">;

/** Shown when a command names an incident that is not the active one, e.g. one just closed. */
export const NOT_ACTIVE = "That incident is no longer active.";

/**
 * What the lens shows when a command is refused, by the phase the incident is in. A phase's
 * default covers every command that is refused there for the same reason.
 */
const REFUSALS: { [P in ActivePhase]: { default: string } & Partial<Record<CommandType, string>> } =
  {
    triaging: { default: "Claude is still diagnosing. Wait for the fix card." },
    ready: {
      default: "That did not work. Try again.",
      UNDO_ACCEPT: "Nothing to undo. The fix was not accepted.",
      RUNBOOK_STEP_CHECK: "That runbook step does not exist.",
    },
    tweaking: { default: "Claude is still revising the fix. Wait for the new card." },
    undo_window: {
      default: "The fix is about to merge. Undo first to change it.",
      ACCEPT_FIX: "Already accepted. It merges in a moment unless you undo.",
      REJECT_FIX: "The fix is about to merge. Undo first to reject it.",
      RUNBOOK_STEP_CHECK: "Runbook steps lock once the fix is accepted.",
    },
    executing: {
      default: "The fix is merging. Wait for the result.",
      UNDO_ACCEPT: "Too late to undo. The fix is already merging.",
    },
  };

export function refusal(command: CommandType, phase: Phase): string {
  if (phase === "resolved" || phase === "escalated" || phase === "failed") return NOT_ACTIVE;
  const byCommand = REFUSALS[phase];
  return byCommand[command] ?? byCommand.default;
}
