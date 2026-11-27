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
import { type OthersBadge, othersBadge, type ScreenId } from "../view";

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
/** The text budget of a full-width line, a margin under the container so the lens never wraps it. */
export const TEXT_PX = FULL_WIDTH - 12;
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
export const NOTHING = quietHint("Nothing to do · 2×TAP inbox");

export const CURSOR = "▶ ";
// Five spaces are as wide as "▶ " (about 26 px), so text does not shift when the cursor moves.
export const NO_CURSOR = "     ";

/** `left`, then spaces, then `right` ending near `width` px; at least two spaces between them. */
export function spread(left: string, right: string, width: number): string {
  const pad = Math.max(
    2,
    Math.floor((width - textWidth(left) - textWidth(right)) / charWidth(" ")),
  );
  return `${left}${" ".repeat(pad)}${right}`;
}

/** Narrower than this, the new incident's name is left out of the badge rather than cut to a stub. */
const BADGE_NAME_MIN_PX = 100;

/** "+2 NEW · inventory-api" when the title leaves room for the name, cut first; else "+2 NEW". */
function badgeText(title: string, badge: OthersBadge, width: number): string {
  if (badge.newest === undefined) return badge.count;
  const head = `${badge.count} · `;
  const room = width - textWidth(title) - 20 - textWidth(head);
  return room < BADGE_NAME_MIN_PX ? badge.count : `${head}${fitWidth(badge.newest, room)}`;
}

/**
 * The title on the left and, on a card, the other open incidents on the right. The card's own
 * title is cut only when even the bare count does not fit beside it.
 */
export function titleLine(title: string, badge: OthersBadge | string | null): string {
  if (badge === null) return fitWidth(title, TEXT_PX);
  const right = typeof badge === "string" ? badge : badgeText(title, badge, TEXT_PX);
  return spread(fitWidth(title, TEXT_PX - textWidth(right) - 20), right, TEXT_PX);
}

/** The hint text on the left of the bottom line and the clock with the connection mark on the right. */
export function hintLine(hint: string, now: number, connection: ConnectionStatus): string {
  const status = `${formatClock(now)}   ${CONNECTION_MARK[connection]}`;
  // The status ends at the right edge, so a wide clock ("22:30") cannot push it onto a new line.
  return spread(fitWidth(hint, STATUS_X - LEFT - 20), status, FULL_WIDTH);
}

/**
 * The title line, the input container and the rule under the title, which every page starts with.
 *
 * Input goes to a container of its own that holds one space, in the right margin. The simulator
 * shifts the text of the capturing container by a few pixels on some scrolls, so that container
 * must show nothing; and a container with no text at all receives no scrolls.
 */
export function header(title: string): Container[] {
  return [
    text({
      id: 1,
      name: "title",
      x: LEFT,
      y: 4,
      width: FULL_WIDTH,
      lines: 1,
      content: title,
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
  ];
}

/** The hint line every page ends with. */
export function footer(content: string, brightness: Brightness): TextContainer {
  return text({
    id: 4,
    name: "hint",
    x: LEFT,
    y: HINT_Y,
    width: FULL_WIDTH,
    lines: 1,
    content,
    brightness,
  });
}

/**
 * Every screen shares the title line at the top (on a card, with the other open incidents' count at
 * its right end), a rule under it, and one line at the bottom with the hint on the left and the
 * clock and connection mark on the right. A server ERROR replaces the hint until the next board or
 * input, and a restored board replaces it until the server answers. A screen that is not a card may
 * put its own `badge` at the title's right end.
 */
export function chrome(
  screen: ScreenId,
  state: AppState,
  title: string,
  hint: Hint,
  body: Container[],
  badge: string | null = null,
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
      ...header(titleLine(title, badge ?? othersBadge(state.lens, state.board))),
      ...body,
      footer(
        hintLine(shownHint.text, state.now, state.connection),
        offline ? 4 : shownHint.brightness,
      ),
    ],
  };
}

/** A horizontal bar of `cells` cells, `filled` of them solid, the rest a thin track. */
export function bar(filled: number, cells: number): string {
  const n = Math.max(0, Math.min(cells, Math.round(filled)));
  return "█".repeat(n) + "▁".repeat(cells - n);
}
