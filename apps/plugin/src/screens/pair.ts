import {
  type AuthRefusal,
  formatDuration,
  formatPairingCode,
  GLASS_WIDTH,
  toLensGlyphs,
} from "@oncall-hud/protocol";
import { formatClock } from "../format";
import type { Page } from "../page";
import { type PairView, refusalLine } from "../pairing";
import { fitWidth, textWidth } from "../text";
import { BODY_TOP, FULL_WIDTH, footer, header, LEFT, linesHeight, text } from "./chrome";

const CODE_BOX = { width: 300, y: BODY_TOP + 38 };
const CODE_X = Math.round((GLASS_WIDTH - CODE_BOX.width) / 2);
const SPACE_PX = 5;

/** "K7QM4XHT" as "K 7 Q M  -  4 X H T", centred in the box: letters apart read at a glance. */
function spacedCode(code: string): string {
  const [a, b] = formatPairingCode(code).split("-");
  const spaced = `${[...(a ?? "")].join(" ")}   -   ${[...(b ?? "")].join(" ")}`;
  return centred(spaced);
}

function centred(line: string): string {
  const inner = CODE_BOX.width - 24;
  const pad = Math.max(0, Math.floor((inner - textWidth(line)) / 2 / SPACE_PX));
  return `${" ".repeat(pad)}${line}`;
}

const fit = (line: string) => fitWidth(line, FULL_WIDTH - 8);

function body(view: PairView, ownerPageUrl: string, now: number): { box: string; lines: string[] } {
  switch (view.kind) {
    case "asking":
      return {
        box: centred("·  ·  ·  ·"),
        lines: ["Asking the OnCall server for a pairing code…"],
      };
    case "code": {
      const shown = formatPairingCode(view.code);
      return {
        box: spacedCode(view.code),
        lines: [
          fit(`Owner: approve it at ${ownerPageUrl}`),
          fit(`or run  pnpm --filter @oncall-hud/server pair ${shown}`),
          "Approve only a code you read on this lens.",
        ],
      };
    }
    case "expired":
      return {
        box: centred("EXPIRED"),
        lines: ["The code expired before it was approved.", "TAP for a new code."],
      };
    case "unreachable":
      return {
        box: centred("×  NO SERVER"),
        lines: [
          fit(`Cannot reach ${new URL(ownerPageUrl).origin}.`),
          `Retrying in ${formatDuration(Math.max(0, view.retryAt - now))} · TAP to retry now`,
        ],
      };
    case "limited":
      return {
        box: centred("WAIT"),
        lines: [
          "The server is limiting new pairing codes.",
          `Asking again in ${formatDuration(Math.max(0, view.retryAt - now))}.`,
        ],
      };
    case "approved":
      return {
        box: centred("√  PAIRED"),
        lines: [fit(`Paired as ${toLensGlyphs(view.name)}. Connecting…`)],
      };
  }
}

function hint(view: PairView): string {
  return view.kind === "code"
    ? `Valid until ${formatClock(view.expiresAt)} · single use · 2×TAP exit`
    : "2×TAP exit";
}

interface Boxed {
  screen: string;
  title: string;
  /** One line above the box, or empty. */
  reason: string;
  box: string;
  lines: string[];
  hint: string;
}

/** The layout of the screens before the HUD: a framed box, up to three lines under it. */
function boxed({ screen, title, reason, box, lines, hint }: Boxed): Page {
  return {
    screen,
    containers: [
      ...header(title),
      text({
        id: 5,
        name: "reason",
        x: LEFT,
        y: BODY_TOP,
        width: FULL_WIDTH,
        lines: 1,
        content: reason,
        brightness: 4,
      }),
      {
        kind: "text",
        id: 6,
        name: "code",
        x: CODE_X,
        y: CODE_BOX.y,
        width: CODE_BOX.width,
        height: linesHeight(1) + 4,
        captures: false,
        content: box,
        brightness: 4,
        frame: { borderWidth: 1, borderColor: 8, borderRadius: 6, padding: 2 },
      },
      text({
        id: 7,
        name: "how",
        x: LEFT,
        y: CODE_BOX.y + linesHeight(1) + 14,
        width: FULL_WIDTH,
        lines: 3,
        content: lines.join("\n"),
        brightness: 2,
      }),
      footer(hint, 1),
    ],
  };
}

/**
 * The glasses before they hold a device token: the code to approve in a framed box, letters
 * spaced apart, then where the owner approves it, and why pairing started if the server refused
 * the token the glasses had.
 */
export function renderPair(
  view: PairView,
  refusal: AuthRefusal | null,
  ownerPageUrl: string,
  now: number,
): Page {
  return boxed({
    screen: "pair",
    title: "ONCALL HUD · PAIR THESE GLASSES",
    reason: refusal === null ? "" : fit(`× ${refusalLine(refusal)}`),
    ...body(view, ownerPageUrl, now),
    hint: hint(view),
  });
}

/** The glasses before they know their server: the address is typed on the phone, which has the
 * keyboard. */
export function renderSetup(): Page {
  return boxed({
    screen: "setup",
    title: "ONCALL HUD · CHOOSE YOUR SERVER",
    reason: "",
    box: centred("ON YOUR PHONE"),
    lines: [
      "Open OnCall HUD in the Even app on your phone",
      "and enter your server's Tailscale address.",
    ],
    hint: "2×TAP exit",
  });
}
