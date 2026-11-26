import { describe, expect, it } from "vitest";
import { refusal } from "./refusals";

describe("refusal", () => {
  it.each([
    ["ACCEPT_FIX", "tweaking", "Claude is still revising the fix. Wait for the new card."],
    ["VOICE_TWEAK", "tweaking", "Claude is still revising the fix. Wait for the new card."],
    ["REJECT_FIX", "triaging", "Claude is still diagnosing. Wait for the fix card."],
    ["UNDO_ACCEPT", "ready", "Nothing to undo. The fix was not accepted."],
    ["RUNBOOK_STEP_CHECK", "ready", "That runbook step does not exist."],
    ["REJECT_FIX", "undo_window", "The fix is about to merge. Undo first to reject it."],
    ["TWEAK_TEXT", "undo_window", "The fix is about to merge. Undo first to change it."],
    ["UNDO_ACCEPT", "executing", "Too late to undo. The fix is already merging."],
    ["ACCEPT_FIX", "executing", "The fix is merging. Wait for the result."],
    ["ACCEPT_FIX", "resolved", "That incident is no longer active."],
  ] as const)(
    "refuses %s while %s with a sentence the wearer can act on",
    (command, phase, text) => {
      expect(refusal(command, phase)).toBe(text);
    },
  );
});
