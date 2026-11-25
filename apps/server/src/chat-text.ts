import type { Diagnosis, Incident, IncidentIn } from "@oncall-hud/protocol";
import type { Alert } from "./ports";

/** Who the chat messages name. A chat-native mention such as <@U123> passes through unchanged. */
export interface Handles {
  onCall: string;
  backup: string;
}

export const DEFAULT_HANDLES: Handles = { onCall: "@om", backup: "@maya" };

export function triageText(incident: Incident, alert: Alert): string {
  return `🚨 ${incident.severity} Detected — Claude agent triaging... ${incident.incidentId} · ${incident.service}: ${alert.title}\n${alert.issueUrl}`;
}

// The handle is what makes the chat app push this ping to the wearer's phone, and from there
// onto the glasses when the plugin is closed.
export function readyText(incident: Incident, diagnosis: Diagnosis, handles: Handles): string {
  const pr = diagnosis.pullRequest;
  return `🚨 ${incident.severity} ${incident.service}: Claude root-caused + PR #${pr.number} ready (${pr.testsPassed}/${pr.testsTotal} tests ✓) -> Open OnCall HUD\nOn call: ${handles.onCall}\n${pr.url}`;
}

export function resolvedText(diagnosis: Diagnosis, handles: Handles): string {
  const pr = diagnosis.pullRequest;
  return `✅ ${handles.onCall} approved Claude fix (PR #${pr.number}) via Even G2 — deploying.\n${pr.url}`;
}

export function escalatedText(diagnosis: Diagnosis, handles: Handles): string {
  const pr = diagnosis.pullRequest;
  return `❌ ${handles.onCall} rejected AI fix (PR #${pr.number}) — paging ${handles.backup} for manual triage.\n${pr.url}`;
}

// The note goes to GitHub, where a chat mention such as <@U123> would show as raw text.
export function rejectionNote(incident: Incident): string {
  return `Rejected by ${DEFAULT_HANDLES.onCall} from OnCall HUD for ${incident.incidentId}. Paging ${DEFAULT_HANDLES.backup} for manual triage.`;
}

export function failedText(incident: IncidentIn<"failed">, handles: Handles): string {
  return `❌ Claude agent could not produce a fix for ${incident.incidentId} (${incident.reason}) — paging ${handles.backup} for manual triage.\n${incident.sentryIssueUrl}`;
}

export function tweakedText(instruction: string, diagnosis: Diagnosis, handles: Handles): string {
  const pr = diagnosis.pullRequest;
  return `🎙️ ${handles.onCall} asked Claude via Even G2: "${instruction}" — PR #${pr.number} updated (${pr.testsPassed}/${pr.testsTotal} tests ✓).\n${pr.url}`;
}
