import { fitToGlass } from "@oncall-hud/protocol";
import { type BoardMessage, closedAt } from "@oncall-hud/protocol/v2";
import { formatClock } from "../format";
import type { Page } from "../page";
import type { AppState } from "../state";
import { BODY_TOP, chrome, FULL_WIDTH, LEFT, quietHint, text } from "./chrome";

// Past about 44 characters the services line wraps, and the body then overflows into a scrollbar.
const SERVICES_MAX_CHARS = 32;
const RECENT_MAX = 3;
const RECENT_SERVICE_MAX_CHARS = 16;

function bodyText(state: AppState, board: BoardMessage | null): string {
  if (board === null) {
    switch (state.connection) {
      case "offline":
        return "× SERVER UNREACHABLE\nRetrying in the background…";
      case "connecting":
        return "○ CONNECTING\nWaiting for the OnCall server…";
      case "online":
        return "○ CONNECTED\nWaiting for the first status…";
    }
  }
  const services = fitToGlass(board.services.join(", "), SERVICES_MAX_CHARS);
  const lines = [
    state.connection === "offline" || state.restored !== null
      ? "○ ALL SYSTEMS NOMINAL · last known"
      : "● ALL SYSTEMS NOMINAL",
    `Services: ${services} (0 active)`,
  ];
  const recent = board.recent.slice(0, RECENT_MAX);
  if (recent.length > 0) lines.push("");
  for (const r of recent) {
    const service = fitToGlass(r.service, RECENT_SERVICE_MAX_CHARS);
    lines.push(
      `${formatClock(closedAt(r.stage))} · ${r.incidentId} · ${service} · ${r.stage.phase}`,
    );
  }
  return lines.join("\n");
}

export function renderStandby(state: AppState, board: BoardMessage | null): Page {
  return chrome(
    "standby",
    state,
    "ONCALL HUD · SHIFT ACTIVE",
    quietHint("TAP sync status · 2×TAP exit on-call shift"),
    [
      text({
        id: 5,
        name: "body",
        x: LEFT,
        y: BODY_TOP + 6,
        width: FULL_WIDTH,
        lines: 6,
        content: bodyText(state, board),
        brightness: 4,
      }),
    ],
  );
}
