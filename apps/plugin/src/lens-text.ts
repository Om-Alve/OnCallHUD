import { toLensCode, toLensGlyphs } from "@oncall-hud/protocol";
import type {
  BoardMessage,
  ClosedStage,
  Incident,
  MergedChange,
  Proposal,
  ServerMessage,
  Stage,
} from "@oncall-hud/protocol/v2";

const g = toLensGlyphs;

type PullRequest = Proposal["pullRequest"];

// The diff comes from a repository the agent writes to: code lines keep their spacing, but every
// glyph still goes through the lens mapping.
function pullRequestForLens(pr: PullRequest): PullRequest {
  const { detail } = pr;
  if (detail === undefined) return pr;
  return {
    ...pr,
    detail: {
      ...detail,
      title: g(detail.title),
      files: detail.files.map((f) => ({ ...f, path: toLensCode(f.path) })),
      lines: detail.lines.map(toLensCode),
    },
  };
}

function proposalForLens(proposal: Proposal): Proposal {
  return {
    ...proposal,
    summary: g(proposal.summary),
    pullRequest: pullRequestForLens(proposal.pullRequest),
    tests: { ...proposal.tests, command: g(proposal.tests.command) },
  };
}

/** Maps the proposal and the free text of a slot, whatever its status. */
function slotForLens<S extends { status: string }>(slot: S): S {
  const out: Record<string, unknown> = { ...slot };
  if ("proposal" in slot && slot.proposal !== undefined) {
    out.proposal = proposalForLens(slot.proposal as Proposal);
  }
  if ("reason" in slot && typeof slot.reason === "string") out.reason = g(slot.reason);
  if ("instruction" in slot && typeof slot.instruction === "string") {
    out.instruction = g(slot.instruction);
  }
  if ("commit" in slot && typeof slot.commit === "object" && slot.commit !== null) {
    const commit = slot.commit as { sha: string; subject: string };
    out.commit = { ...commit, subject: g(commit.subject) };
  }
  return out as S;
}

function mergedForLens(merged: MergedChange): MergedChange {
  return { ...merged, proposal: proposalForLens(merged.proposal) };
}

function stageForLens<S extends Stage>(stage: S): S {
  const s: Stage = stage;
  switch (s.phase) {
    case "queued":
      return stage;
    case "diagnosing":
      return { ...s, steps: s.steps.map((step) => ({ ...step, label: g(step.label) })) } as S;
    case "ready":
      return {
        ...s,
        rootCause: g(s.rootCause),
        ...(s.fix === undefined ? {} : { fix: slotForLens(s.fix) }),
        ...(s.revert === undefined ? {} : { revert: slotForLens(s.revert) }),
        ...(s.notice === undefined ? {} : { notice: g(s.notice) }),
      } as S;
    case "undo_window":
    case "merging":
      return {
        ...s,
        accepted: { ...s.accepted, before: stageForLens(s.accepted.before) },
      } as S;
    case "watching":
    case "resolved":
      return { ...s, merged: mergedForLens(s.merged) } as S;
    case "regressed":
      return {
        ...s,
        merged: mergedForLens(s.merged),
        rollback: slotForLens(s.rollback),
        ...(s.notice === undefined ? {} : { notice: g(s.notice) }),
      } as S;
    case "escalated":
      return {
        ...s,
        ...(s.merged === undefined ? {} : { merged: mergedForLens(s.merged) }),
        ...(s.rollback === undefined ? {} : { rollback: mergedForLens(s.rollback) }),
      } as S;
    case "failed":
      return { ...s, reason: g(s.reason) } as S;
  }
}

function incidentForLens(incident: Incident): Incident {
  const runbook = incident.runbook;
  return {
    ...incident,
    service: g(incident.service),
    issues: incident.issues.map((issue) => ({ ...issue, title: g(issue.title) })),
    ...(runbook === undefined
      ? {}
      : { runbook: { ...runbook, title: g(runbook.title), steps: runbook.steps.map(g) } }),
    stage: stageForLens(incident.stage),
  };
}

export function boardForLens(board: BoardMessage): BoardMessage {
  return {
    ...board,
    services: board.services.map(g),
    incidents: board.incidents.map(incidentForLens),
    recent: board.recent.map((r) => ({
      ...r,
      service: g(r.service),
      stage: stageForLens<ClosedStage>(r.stage),
    })),
  };
}

/** Every string the server sends, in glyphs the lens draws. Applied once, where messages enter the state. */
export function messageForLens(message: ServerMessage): ServerMessage {
  switch (message.type) {
    case "ERROR":
      return { ...message, message: g(message.message) };
    case "BOARD":
      return boardForLens(message);
  }
}
