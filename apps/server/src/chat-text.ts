import {
  type AlertFacts,
  acceptedProposal,
  type DeviceIdentity,
  type Incident,
  type IncidentIn,
  type Proposal,
  type ProposalKind,
  type ReadyStage,
  type TestRun,
} from "@oncall-hud/protocol";

/** Who the chat messages name. A chat-native mention such as <@U123> passes through unchanged. */
export interface Handles {
  onCall: string;
  backup: string;
}

export const DEFAULT_HANDLES: Handles = { onCall: "@om", backup: "@maya" };

const KIND: Record<ProposalKind, string> = { fix: "fix", revert: "revert", rollback: "rollback" };

export function testsText(tests: TestRun): string {
  return tests.kind === "counted"
    ? `${tests.passed}/${tests.total} tests ✓`
    : `${tests.command} passed ✓`;
}

/** The paired glasses a decision came from, by the name the owner gave them. */
function fromDevice(by: DeviceIdentity | undefined): string {
  return by === undefined ? "via Even G2" : `from ${by.name}`;
}

const fromDeviceIfKnown = (by: DeviceIdentity | undefined) =>
  by === undefined ? "" : ` from ${by.name}`;

function minutes(ms: number): string {
  const value = Math.round(ms / 60_000);
  return value === 1 ? "1 min" : `${value} min`;
}

export function triageText(incident: Incident, alert: AlertFacts, waiting: boolean): string {
  const who = waiting ? "waiting for a free Claude agent" : "Claude agent triaging...";
  return `🚨 ${incident.severity} Detected — ${who} ${incident.incidentId} · ${incident.service}: ${alert.title}\n${alert.issueUrl}`;
}

/** Said in the first post of a new thread when the server restarted with the incident open. */
export function restartedText(incident: Incident): string {
  const issue = incident.issues[0];
  return `♻️ OnCall HUD restarted; ${incident.incidentId} · ${incident.service} continues in this thread (${incident.stage.phase}).${issue ? `\n${issue.url}` : ""}`;
}

/** Said in the incident's own thread when the server restarted with the incident open. */
export function resumedText(incident: Incident): string {
  return `♻️ OnCall HUD restarted; ${incident.incidentId} continues (${incident.stage.phase}).`;
}

function offered(stage: ReadyStage): Proposal[] {
  return [stage.fix, stage.revert].flatMap((slot) =>
    slot && "proposal" in slot && slot.proposal ? [slot.proposal] : [],
  );
}

// The handle is what makes the chat app push this ping to the wearer's phone, and from there
// onto the glasses when the plugin is closed.
export function readyText(incident: IncidentIn<"ready">, handles: Handles): string {
  const stage = incident.stage;
  const parts: string[] = [];
  if (stage.fix && stage.fix.status !== "revising") {
    const pr = stage.fix.proposal;
    parts.push(`fix PR #${pr.pullRequest.number} (${testsText(pr.tests)})`);
  }
  if (stage.revert) {
    const pr = stage.revert.status === "preparing" ? undefined : stage.revert.proposal;
    const sha = stage.revert.commit.sha.slice(0, 7);
    parts.push(
      pr
        ? `revert of ${sha} PR #${pr.pullRequest.number} (${testsText(pr.tests)})`
        : `revert of ${sha} (preparing)`,
    );
  }
  const links = offered(stage).map((proposal) => proposal.pullRequest.url);
  return `🚨 ${incident.severity} ${incident.service}: Claude root-caused ${incident.incidentId} + ${parts.join(" and ")} ready -> Open OnCall HUD\nOn call: ${handles.onCall}${links.map((url) => `\n${url}`).join("")}`;
}

export function tweakedText(instruction: string, proposal: Proposal, handles: Handles): string {
  const pr = proposal.pullRequest;
  return `🎙️ ${handles.onCall} asked Claude via Even G2: "${instruction}" — PR #${pr.number} updated (${testsText(proposal.tests)}).\n${pr.url}`;
}

export function watchingText(
  incident: IncidentIn<"watching">,
  watchMs: number,
  handles: Handles,
): string {
  const { kind, proposal, acceptedBy } = incident.stage.merged;
  const pr = proposal.pullRequest;
  return `✅ ${handles.onCall} approved the ${KIND[kind]} for ${incident.incidentId} (PR #${pr.number}) ${fromDevice(acceptedBy)} — merged, watching errors for ${minutes(watchMs)}.\n${pr.url}`;
}

/** ACCEPT_MODE=ready: the accepted PR is ready for review, and a person merges it on GitHub. */
export function awaitingMergeText(incident: IncidentIn<"merging">, handles: Handles): string {
  const { kind } = incident.stage.accepted;
  const pr = acceptedProposal(incident.stage).pullRequest;
  return `👀 ${handles.onCall} accepted the ${KIND[kind]} for ${incident.incidentId} via Even G2 — PR #${pr.number} is ready for review and waits for a merge on GitHub; the watch starts once it is merged.\n${pr.url}`;
}

export function regressedText(incident: IncidentIn<"regressed">, handles: Handles): string {
  const pr = incident.stage.merged.proposal.pullRequest;
  return `⚠️ ${handles.onCall} errors continued on ${incident.service} after PR #${pr.number} merged for ${incident.incidentId} (${incident.stage.eventsSinceMerge} since the merge) — preparing a rollback; keep or roll back on OnCall HUD.\n${pr.url}`;
}

export function resolvedText(
  incident: IncidentIn<"resolved">,
  watchMs: number,
  handles: Handles,
): string {
  const { kind, proposal, acceptedBy } = incident.stage.merged;
  const pr = proposal.pullRequest;
  return `✅ ${incident.incidentId} resolved: no errors for ${minutes(watchMs)} after ${handles.onCall} merged the ${KIND[kind]} (PR #${pr.number}) ${fromDevice(acceptedBy)}.\n${pr.url}`;
}

export function escalatedText(incident: IncidentIn<"escalated">, handles: Handles): string {
  const stage = incident.stage;
  switch (stage.reason) {
    case "rejected":
      return `❌ ${handles.onCall} rejected the AI proposals for ${incident.incidentId}${fromDeviceIfKnown(stage.by)} — paging ${handles.backup} for manual triage.`;
    case "kept_after_regression": {
      const pr = stage.merged?.proposal.pullRequest;
      return `❌ ${handles.onCall} kept PR #${pr?.number} for ${incident.incidentId}${fromDeviceIfKnown(stage.by)} although errors continued — paging ${handles.backup} for manual triage.${pr ? `\n${pr.url}` : ""}`;
    }
    case "rolled_back": {
      const pr = stage.rollback?.proposal.pullRequest;
      return `↩️ ${handles.onCall} rolled back ${incident.incidentId} via PR #${pr?.number}${fromDeviceIfKnown(stage.rollback?.acceptedBy ?? stage.by)}; the original error is back — paging ${handles.backup} for manual triage.${pr ? `\n${pr.url}` : ""}`;
    }
  }
}

export function failedText(incident: IncidentIn<"failed">, handles: Handles): string {
  const issue = incident.issues[0];
  return `❌ Claude agent could not produce a fix for ${incident.incidentId} (${incident.stage.reason}) — paging ${handles.backup} for manual triage.${issue ? `\n${issue.url}` : ""}`;
}

// The notes go to GitHub, where a chat mention such as <@U123> would show as raw text.
export function rejectionNote(incidentId: string): string {
  return `Rejected by ${DEFAULT_HANDLES.onCall} from OnCall HUD for ${incidentId}. Paging ${DEFAULT_HANDLES.backup} for manual triage.`;
}

/** On a PR an earlier attempt at the incident's work opened and the server never took up. */
export function leftoverNote(incidentId: string): string {
  return `Closed by OnCall HUD: an interrupted run for ${incidentId} left this PR; another run took its place.`;
}

/** On a PR of an incident that closed before its PRs were all closed. */
export function closedNote(incidentId: string): string {
  return `Closed by OnCall HUD: ${incidentId} is closed.`;
}

/** The squash commit's message: who approved the merge, from which paired glasses. */
export function mergeNote(by: DeviceIdentity | undefined): string {
  return by === undefined
    ? "Approved on OnCall HUD."
    : `Approved on OnCall HUD from ${by.name} (device ${by.deviceId}).`;
}

export function unchosenNote(incidentId: string, merged: Proposal): string {
  return `Closed by OnCall HUD: ${incidentId} merged PR #${merged.pullRequest.number} instead.`;
}
