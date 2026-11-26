import {
  type Incident,
  type PullRequest,
  type ServerMessage,
  toLensCode,
  toLensGlyphs,
} from "@oncall-hud/protocol";

const g = toLensGlyphs;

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

function incidentForLens(incident: Incident): Incident {
  const base = { ...incident, service: g(incident.service) };
  switch (base.phase) {
    case "triaging":
      return { ...base, steps: base.steps.map((s) => ({ ...s, label: g(s.label) })) };
    case "failed":
      return { ...base, reason: g(base.reason) };
    default: {
      const { diagnosis } = base;
      const runbook = diagnosis.matchedRunbook;
      const withDiagnosis = {
        ...base,
        diagnosis: {
          ...diagnosis,
          rootCauseOneLiner: g(diagnosis.rootCauseOneLiner),
          proposedFixOneLiner: g(diagnosis.proposedFixOneLiner),
          pullRequest: pullRequestForLens(diagnosis.pullRequest),
          ...(runbook === undefined
            ? {}
            : {
                matchedRunbook: {
                  ...runbook,
                  title: g(runbook.title),
                  steps: runbook.steps.map(g),
                },
              }),
        },
      };
      if (withDiagnosis.phase === "ready" && withDiagnosis.notice !== undefined) {
        return { ...withDiagnosis, notice: g(withDiagnosis.notice) };
      }
      if (withDiagnosis.phase === "tweaking") {
        return { ...withDiagnosis, instruction: g(withDiagnosis.instruction) };
      }
      return withDiagnosis;
    }
  }
}

/** Every string the server sends, in glyphs the lens draws. Applied once, where messages enter the state. */
export function messageForLens(message: ServerMessage): ServerMessage {
  switch (message.type) {
    case "ERROR":
      return { ...message, message: g(message.message) };
    case "STANDBY":
      return {
        ...message,
        services: message.services.map(g),
        recent: message.recent.map((r) => ({ ...r, service: g(r.service) })),
      };
    case "INCIDENT_UPDATE":
      return { ...message, incident: incidentForLens(message.incident) };
  }
}
