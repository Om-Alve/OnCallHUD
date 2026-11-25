import type { Diagnosis, Incident, IncidentIn } from "@oncall-hud/protocol";
import type { Alert } from "./ports";

// Handles from the spec's demo script. They become config once real chat adapters land.
const ON_CALL = "@om";
const BACKUP = "@maya";

export function triageText(incident: Incident, alert: Alert): string {
  return `🚨 ${incident.severity} Detected — Claude agent triaging... ${incident.incidentId} · ${incident.service}: ${alert.title} ${alert.issueUrl}`;
}

export function readyText(incident: Incident, diagnosis: Diagnosis): string {
  const pr = diagnosis.pullRequest;
  return `🚨 ${incident.severity} ${incident.service}: Claude root-caused + PR #${pr.number} ready (${pr.testsPassed}/${pr.testsTotal} tests ✓) -> Open OnCall HUD`;
}

export function resolvedText(diagnosis: Diagnosis): string {
  return `✅ ${ON_CALL} approved Claude fix (PR #${diagnosis.pullRequest.number}) via Even G2 — deploying.`;
}

export function escalatedText(diagnosis: Diagnosis): string {
  return `❌ ${ON_CALL} rejected AI fix (PR #${diagnosis.pullRequest.number}) — paging ${BACKUP} for manual triage.`;
}

export function rejectionNote(incident: Incident): string {
  return `Rejected by ${ON_CALL} from OnCall HUD for ${incident.incidentId}. Paging ${BACKUP} for manual triage.`;
}

export function failedText(incident: IncidentIn<"failed">): string {
  return `❌ Claude agent could not produce a fix for ${incident.incidentId} (${incident.reason}) — paging ${BACKUP} for manual triage.`;
}
