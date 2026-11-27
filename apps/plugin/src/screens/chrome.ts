import {
  fitToBytes,
  GLASS_HEIGHT,
  GLASS_WIDTH,
  TEXT_CONTAINER_MAX_BYTES,
} from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Brightness, Container, Page, TextContainer } from "../page";
import type { AppState, ConnectionStatus } from "../state";
import { charWidth, fitWidth, textWidth } from "../text";
import { othersBadge, type ScreenId } from "../view";

// "✓" from the spec mockup renders blank on the lens font; "√", "…" and "×" render (see docs/even-hub-notes.md).
export const CONNECTION_MARK: Record<ConnectionStatus, string> = {
  online: "WS √",
  connecting: "WS …",
  offline: "WS ×",
};

/** Where accept and reject post. The channel is configured on the server, so the lens names only
 * the service. */
export const CHAT = "Slack";

/** The hint while the lens shows the snapshot saved before a restart. */
export const restoredHint = (savedAt: number) =>
  `Saved ${formatClock(savedAt)} · waiting for the server`;

export const LEFT = 16;
export const RIGHT = 560;
export const FULL_WIDTH = RIGHT - LEFT;
export const LINE_PX = 27;
/** The top of the area between the title rule and the hint line. */
export const BODY_TOP = 50;
export const HINT_Y = 250;
const INPUT_X = RIGHT + 2;

/** A container height that holds `lines` lines exactly, so no scrollbar appears. */
export const linesHeight = (lines: number) => lines * LINE_PX + 8;

const STATUS_X = 450;

export interface TextSpec {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  lines: number;
  content: string;
  brightness: Brightness;
}

export function text(spec: TextSpec): TextContainer {
  return {
    kind: "text",
    id: spec.id,
    name: spec.name,
    x: spec.x,
    y: spec.y,
    width: spec.width,
    height: linesHeight(spec.lines),
    captures: false,
    // A backstop; screens size their text below this.
    content: fitToBytes(spec.content, TEXT_CONTAINER_MAX_BYTES),
    brightness: spec.brightness,
  };
}

export interface Hint {
  text: string;
  brightness: Brightness;
}

export const quietHint = (value: string): Hint => ({ text: value, brightness: 1 });
export const loudHint = (value: string): Hint => ({ text: value, brightness: 4 });

/** The title on the left and, on a card, the count of the other open incidents on the right. */
export function titleLine(title: string, badge: string | null): string {
  const width = FULL_WIDTH - 12;
  if (badge === null) return fitWidth(title, width);
  const left = fitWidth(title, width - textWidth(badge) - 20);
  const pad = Math.max(
    2,
    Math.floor((width - textWidth(left) - textWidth(badge)) / charWidth(" ")),
  );
  return `${left}${" ".repeat(pad)}${badge}`;
}

/** The hint text on the left of the bottom line and the clock with the connection mark on the right. */
export function hintLine(hint: string, now: number, connection: ConnectionStatus): string {
  const status = `${formatClock(now)}   ${CONNECTION_MARK[connection]}`;
  const left = fitWidth(hint, STATUS_X - LEFT - 20);
  // The status ends at the right edge, so a wide clock ("22:30") cannot push it onto a new line.
  const room = FULL_WIDTH - textWidth(left) - textWidth(status);
  const pad = Math.max(2, Math.floor(room / charWidth(" ")));
  return `${left}${" ".repeat(pad)}${status}`;
}

/**
 * Every screen shares the title line at the top (on a card, with the other open incidents' count at
 * its right end), a rule under it, and one line at the bottom with
 * the hint on the left and the clock and connection mark on the right. A server ERROR replaces the
 * hint until the next board or input, and a restored board replaces it until the server answers.
 *
 * Input goes to a container of its own that holds one space, in the right margin. The simulator
 * shifts the text of the capturing container by a few pixels on some scrolls, so that container
 * must show nothing; and a container with no text at all receives no scrolls.
 */
export function chrome(
  screen: ScreenId,
  state: AppState,
  title: string,
  hint: Hint,
  body: Container[],
): Page {
  const shownHint =
    state.error !== null
      ? loudHint(`× ${state.error}`)
      : state.restored !== null
        ? loudHint(restoredHint(state.restored.savedAt))
        : hint;
  const offline = state.connection === "offline";
  return {
    screen,
    containers: [
      text({
        id: 1,
        name: "title",
        x: LEFT,
        y: 4,
        width: FULL_WIDTH,
        lines: 1,
        content: titleLine(title, othersBadge(state.lens, state.board)),
        brightness: 4,
      }),
      {
        kind: "text",
        id: 2,
        name: "input",
        x: INPUT_X,
        y: 0,
        width: GLASS_WIDTH - INPUT_X,
        height: GLASS_HEIGHT,
        captures: true,
        content: " ",
        brightness: 0,
      },
      {
        kind: "text",
        id: 3,
        name: "rule",
        x: LEFT,
        y: 42,
        width: FULL_WIDTH,
        height: 1,
        captures: false,
        content: "",
        brightness: 4,
        frame: { borderWidth: 1, borderColor: 8, borderRadius: 0, padding: 0 },
      },
      ...body,
      text({
        id: 4,
        name: "hint",
        x: LEFT,
        y: HINT_Y,
        width: FULL_WIDTH,
        lines: 1,
        content: hintLine(shownHint.text, state.now, state.connection),
        brightness: offline ? 4 : shownHint.brightness,
      }),
    ],
  };
}

/** A horizontal bar of `cells` cells, `filled` of them solid, the rest a thin track. */
export function bar(filled: number, cells: number): string {
  const n = Math.max(0, Math.min(cells, Math.round(filled)));
  return "█".repeat(n) + "▁".repeat(cells - n);
}
