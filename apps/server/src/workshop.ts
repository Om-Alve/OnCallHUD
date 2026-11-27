import type { AlertFacts, CommitRef, Incident, ProgressStep, Proposal } from "@oncall-hud/protocol";

/**
 * The work that needs a checkout of the repository (PLAN-2.md 6.3 and 6.4). The incident service
 * starts one call per `pendingWork` item of kind diagnose, revise, prepare or retest, and turns
 * the result into the protocol's event. A call rejects with an Error whose message is one line
 * the lens can show; an aborted call rejects and leaves nothing behind that a later call needs.
 */
export interface Workshop {
  /** Runs the agent on the alert. No `fix` means the agent found a cause and no change it trusts. */
  diagnose(
    input: { incident: Incident; alert: AlertFacts },
    context: WorkContext,
  ): Promise<Diagnosed>;
  /** Runs the agent on the engineer's instruction; resolves with the fix as revised and re-tested. */
  revise(
    input: { incident: Incident; instruction: string },
    context: WorkContext,
  ): Promise<Proposal>;
  /** No model: reverts `revertOf` on a branch from main, runs the suite, opens a Draft PR. */
  prepare(
    input: { incident: Incident; proposal: "revert" | "rollback"; revertOf: CommitRef["sha"] },
    context: WorkContext,
  ): Promise<Proposal>;
  /** No model: merges main into the proposal's branch, runs the suite, pushes. */
  retest(
    input: { incident: Incident; proposal: Proposal },
    context: WorkContext,
  ): Promise<Proposal>;
  /** Frees what is kept for this incident, such as its checkouts, once it has closed. */
  release(incidentId: string): Promise<void>;
  /** Frees everything, including work still running; called on shutdown. */
  releaseAll(): Promise<void>;
}

export interface WorkContext {
  signal: AbortSignal;
  onStep: (step: ProgressStep) => void;
  /**
   * Called before every push, once the commit is made and its tests passed. The server records
   * it before it returns, so if it stops before it hears the result, the next start can tell this
   * push from anyone else's and find every branch the call created. `proposal` is what a push to
   * an open PR (a revision, a re-test) makes the proposal. It throws when the work is no longer
   * wanted, and then nothing may be pushed.
   */
  beforePush: (push: { branch: string; headSha: string; proposal?: Proposal }) => void;
}

export interface Diagnosed {
  rootCause: string;
  fix?: Proposal;
  suspectCommit?: CommitRef;
}
