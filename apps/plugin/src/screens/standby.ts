import type { BoardMessage } from "@oncall-hud/protocol";
import type { Brightness, Page } from "../page";
import { type AppState, standbyAllClear } from "../state";
import { fitWidth } from "../text";
import { INPUT, LEFT, TEXT_PX, text } from "./chrome";

interface Status {
  line: string;
  brightness: Brightness;
}

const quiet = (line: string): Status => ({ line, brightness: 1 });
const loud = (line: string): Status => ({ line, brightness: 4 });

function status(state: AppState, board: BoardMessage | null): Status {
  if (state.error !== null) return loud(`× ${state.error}`);
  if (board === null) {
    switch (state.connection) {
      case "offline":
        return loud("× On call · server unreachable · retrying");
      case "connecting":
        return quiet("○ On call · connecting…");
      case "online":
        return quiet("○ On call · waiting for the first status…");
    }
  }
  if (state.connection === "offline" || state.restored !== null) {
    return loud("× On call · offline · all clear when last seen");
  }
  // A server with no Sentry project, as in fake mode, names no service to count.
  const count = board.services.length;
  const services = count === 0 ? "" : count === 1 ? " · 1 service" : ` · ${count} services`;
  return quiet(`● On call${services} · all clear`);
}

/**
 * Standby is what the wearer looks through for most of a shift, so it draws nothing: the lens is
 * dark while all is clear. One dim line in the top corner says so for a few seconds after standby
 * is reached or touched. The line stays, and is bright, only while the wearer should know
 * something: the server cannot be reached. An incident replaces this page by itself.
 */
export function renderStandby(state: AppState, board: BoardMessage | null): Page {
  if (standbyAllClear(state) && state.now >= state.standbyShownUntil) {
    return { screen: "standby", containers: [INPUT] };
  }
  const { line, brightness } = status(state, board);
  return {
    screen: "standby",
    containers: [
      INPUT,
      text({
        id: 1,
        name: "status",
        x: LEFT,
        y: 4,
        width: TEXT_PX + 12,
        lines: 1,
        content: fitWidth(line, TEXT_PX),
        brightness,
      }),
    ],
  };
}
