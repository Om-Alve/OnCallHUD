import { fitToGlass } from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Page } from "../page";
import type { AppState, ConnectionStatus, InputEvent, Snapshot, Step } from "../state";

// "✓" from the spec mockup renders blank on the lens font; "√", "…" and "×" render (see docs/even-hub-notes.md).
export const CONNECTION_MARK: Record<ConnectionStatus, string> = {
  online: "WS √",
  connecting: "WS …",
  offline: "WS ×",
};

// Past about 44 characters the services line wraps, and the body then overflows into a scrollbar.
const SERVICES_MAX_CHARS = 32;
const RECENT_MAX = 3;
const RECENT_SERVICE_MAX_CHARS = 16;

function bodyText(state: AppState): string {
  const snapshot = state.snapshot;
  if (snapshot === null) {
    switch (state.connection) {
      case "offline":
        return "× SERVER UNREACHABLE\nRetrying in the background…";
      case "connecting":
        return "○ CONNECTING\nWaiting for the OnCall server…";
      case "online":
        return "○ CONNECTED\nWaiting for the first status…";
    }
  }
  return snapshotText(snapshot, state.connection === "offline");
}

function snapshotText(snapshot: Snapshot, stale: boolean): string {
  if (snapshot.type === "INCIDENT_UPDATE") {
    const { incident } = snapshot;
    return `▲ INCIDENT ACTIVE\n${incident.severity} ${incident.incidentId} · ${incident.service} · ${incident.phase}`;
  }
  const services = fitToGlass(snapshot.services.join(", "), SERVICES_MAX_CHARS);
  const lines = [
    stale ? "○ ALL SYSTEMS NOMINAL · last known" : "● ALL SYSTEMS NOMINAL",
    `Services: ${services} (0 active)`,
  ];
  const recent = snapshot.recent.slice(0, RECENT_MAX);
  if (recent.length > 0) lines.push("");
  for (const r of recent) {
    const service = fitToGlass(r.service, RECENT_SERVICE_MAX_CHARS);
    lines.push(`${formatClock(r.closedAt)} · ${r.incidentId} · ${service} · ${r.outcome}`);
  }
  return lines.join("\n");
}

export function renderStandby(state: AppState): Page {
  return {
    screen: "standby",
    containers: [
      {
        kind: "text",
        id: 1,
        name: "title",
        x: 16,
        y: 6,
        width: 336,
        height: 36,
        captures: false,
        content: "ONCALL HUD · SHIFT ACTIVE",
      },
      {
        kind: "text",
        id: 2,
        name: "status",
        x: 392,
        y: 6,
        width: 160,
        height: 36,
        captures: false,
        content: `${formatClock(state.now)}   ${CONNECTION_MARK[state.connection]}`,
      },
      {
        kind: "text",
        id: 3,
        name: "rule",
        x: 16,
        y: 46,
        width: 536,
        height: 1,
        captures: false,
        content: "",
        frame: { borderWidth: 1, borderColor: 8, borderRadius: 0, padding: 0 },
      },
      {
        kind: "text",
        id: 4,
        name: "body",
        x: 16,
        y: 58,
        width: 536,
        height: 176,
        captures: true,
        content: bodyText(state),
      },
      {
        kind: "text",
        id: 5,
        name: "hints",
        x: 16,
        y: 244,
        width: 536,
        height: 36,
        captures: false,
        content: "[TAP] Sync status          [2×TAP] Exit on-call shift",
      },
    ],
  };
}

export function standbyInput(state: AppState, event: InputEvent): Step {
  switch (event.type) {
    case "tap":
      return { state, effects: [{ type: "send", message: { type: "SYNC" } }] };
    case "double_tap":
      return { state, effects: [{ type: "exit" }] };
    default:
      return { state, effects: [] };
  }
}
