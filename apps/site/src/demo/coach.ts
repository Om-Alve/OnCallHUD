// What the console says about the lens: one sentence on what is happening, and what each ring
// control does on the current screen. Both follow the plugin's `navigate.ts` and `voice.ts` and
// the hint line each screen draws.
import type { ActivityEvent, DemoSnapshot, Page, RingInput } from "../sim/contract";

/** The inputs the console has buttons for; a hold is one button. */
export type RingControl = "tap" | "double_tap" | "scroll_up" | "scroll_down" | "hold";

export const RING_CONTROLS: readonly RingControl[] = [
  "scroll_up",
  "tap",
  "scroll_down",
  "double_tap",
  "hold",
];

export function controlOf(input: RingInput): RingControl {
  return input === "hold_start" || input === "hold_end" ? "hold" : input;
}

function container(page: Page, name: string) {
  for (const c of page.containers) if (c.kind === "text" && c.name === name) return c;
  return undefined;
}

function texts(page: Page, name: string): string | undefined {
  return container(page, name)?.content;
}

/** The left part of the lens's bottom line, without the clock and the connection mark. */
export function lensHint(page: Page): string {
  const line = texts(page, "hint") ?? "";
  return (line.split(/\s{2,}/)[0] ?? "").trim();
}

function pageHas(page: Page, needle: string): boolean {
  return page.containers.some((c) => c.kind === "text" && c.content.includes(needle));
}

/** The incident a card is about, read from its title line, such as "INC-204". */
export function cardIncident(page: Page): string | null {
  return texts(page, "title")?.match(/INC-\d+/)?.[0] ?? null;
}

/** The cockpit's menu as the lens spells it, and the item under the cursor. */
function menuOf(page: Page): { items: string[]; cursor: number } {
  const menu = texts(page, "menu") ?? "";
  const items: string[] = menu.match(/[A-Z]{3,}/g) ?? [];
  const at = menu.match(/▶\s*([A-Z]+)/)?.[1];
  return { items, cursor: Math.max(0, at === undefined ? 0 : items.indexOf(at)) };
}

/** True when the lens draws nothing but its input container: the dark standby. */
export function lensIsDark(page: Page): boolean {
  return !page.containers.some((c) => c.kind === "image" || c.content.trim() !== "");
}

/** What each control does here; null means it does nothing on this screen. */
export type Effects = Record<RingControl, string | null>;

export interface Coach {
  /** A stable name for the state, for tests and for keys. */
  key: string;
  /** One sentence on what is happening. */
  text: string;
  /** A refusal or warning the lens is showing, quoted as it is. */
  lens?: string;
  effects: Effects;
  /** The control to press next, if there is an obvious one. */
  next: RingControl | null;
  /** Something is running on its own, so the console shows time passing. */
  waiting?: boolean;
}

const NONE: Effects = {
  tap: null,
  double_tap: null,
  scroll_up: null,
  scroll_down: null,
  hold: null,
};

const fx = (effects: Partial<Effects>): Effects => ({ ...NONE, ...effects });
const TO_INBOX = fx({ tap: "back to the inbox", double_tap: "back to the inbox" });
const CLOSE = fx({ tap: "close the card", double_tap: "close the card" });
const BACK_TO_CARD = "back to the card";

function openCount(snap: DemoSnapshot): number {
  return snap.incidents.filter((i) => i.open).length;
}

const NAMES: Record<string, string> = {
  FIX: "open the fix",
  ACCEPT: "open the fix",
  REVERT: "open the revert",
  ROLLBACK: "open the rollback",
  REJECT: "open the reject",
  KEEP: "open the keep",
};

/** The coach for the snapshot. `holding` is whether the console's hold is pressed now. */
export function coach(snap: DemoSnapshot, holding: boolean): Coach {
  const { page } = snap;
  const hint = lensHint(page);
  // A card's hint is bright only when it says what just happened or why something cannot be done;
  // elsewhere a bright hint is the screen's own instruction, which the controls already say.
  const card = snap.screen === "cockpit" || snap.screen === "regressed";
  const loud = (container(page, "hint")?.brightness ?? 0) >= 4;
  const warning = /^[×▲]/.test(hint) || (card && loud) ? hint : undefined;
  const at = (c: Coach): Coach => (warning ? { ...c, lens: warning } : c);

  switch (snap.screen) {
    case "standby":
      if (snap.connection === "connecting") {
        return {
          key: "connecting",
          text: "The glasses are connecting to the server.",
          effects: NONE,
          next: null,
        };
      }
      if (snap.connection === "offline") {
        return {
          key: "standby-offline",
          text: "The glasses cannot reach the server, so nothing gets through until you reconnect.",
          effects: fx({ tap: "show the status" }),
          next: null,
        };
      }
      return {
        key: "standby",
        text: "All is clear, so the lens stays dark until a service crashes.",
        effects: fx({ tap: "show the status" }),
        next: null,
      };
    case "inbox": {
      const n = openCount(snap);
      return at({
        key: "inbox",
        text:
          n === 1
            ? "The inbox lists the one open incident, and a tap opens it."
            : `The inbox lists ${n} open incidents, and the cursor picks the one to open.`,
        effects: fx({
          tap: "open this incident",
          scroll_up: "move the cursor",
          scroll_down: "move the cursor",
        }),
        next: "tap",
      });
    }
    case "queued":
      return at({
        key: "queued",
        text: "Every agent is busy, so this incident waits for the next one to free up.",
        effects: TO_INBOX,
        next: null,
        waiting: true,
      });
    case "diagnosing":
      return at({
        key: "diagnosing",
        text: "Claude is reading the stack trace and the code, and writing a fix with a test.",
        effects: TO_INBOX,
        next: null,
        waiting: true,
      });
    case "cockpit": {
      const { items, cursor } = menuOf(page);
      const item = items[cursor] ?? "FIX";
      const move = (to: number) => {
        const target = items[to];
        return target === undefined ? null : `move to ${target}`;
      };
      const changing = hint.startsWith("▲");
      const speaks = (items.includes("FIX") || items.includes("ACCEPT")) && !changing;
      return at({
        key: changing ? "cockpit-changing" : "cockpit",
        text: changing
          ? "The card is updating, and the lens's bottom line says what it waits for."
          : "Claude's fix is tested and on the card, waiting for your decision.",
        effects: fx({
          tap: NAMES[item] ?? "open it",
          scroll_up: move(cursor - 1),
          scroll_down: move(cursor + 1),
          double_tap: "back to the inbox",
          hold: speaks ? "say a change" : null,
        }),
        next: changing ? null : "tap",
        waiting: changing,
      });
    }
    case "regressed": {
      const { items, cursor } = menuOf(page);
      const item = items[cursor] ?? "ROLLBACK";
      const changing = hint.startsWith("▲");
      return at({
        key: changing ? "regressed-changing" : "regressed",
        text: changing
          ? "The errors came back after the merge, and a rollback is being prepared and tested."
          : "The errors came back after the merge, so the server offers a tested rollback.",
        effects: fx({
          tap: NAMES[item] ?? "open it",
          scroll_up: cursor > 0 ? `move to ${items[cursor - 1]}` : null,
          scroll_down: cursor < items.length - 1 ? `move to ${items[cursor + 1]}` : null,
          double_tap: "back to the inbox",
        }),
        next: changing ? null : "tap",
        waiting: changing,
      });
    }
    case "voice":
      if (snap.micOpen || hint.startsWith("RELEASE")) {
        return at({
          key: "voice-recording",
          text: "The microphone is listening, and it hears the words in the box beside Hold.",
          effects: fx({ hold: "let go to review", tap: "stop and review", double_tap: "cancel" }),
          next: "hold",
        });
      }
      if (hint.startsWith("TAP send")) {
        return at({
          key: "voice-review",
          text: "The lens shows what the server heard, so check it before you send it.",
          effects: fx({ tap: "send it to Claude", hold: "say it again", double_tap: "cancel" }),
          next: "tap",
        });
      }
      if (hint.startsWith("Waiting for the transcript")) {
        return at({
          key: "voice-transcribing",
          text: "The server is turning the recording into words.",
          effects: fx({ double_tap: "cancel" }),
          next: null,
          waiting: true,
        });
      }
      return at({
        key: "voice-sending",
        text: "Claude is revising the pull request with your words and running the tests again.",
        effects: fx({ double_tap: BACK_TO_CARD }),
        next: null,
        waiting: true,
      });
    case "accept_confirm": {
      const diff = hint.includes("2×TAP PR") ? "show the diff" : "go back";
      if (pageHas(page, "Accepted · waiting")) {
        return at({
          key: "accept-sent",
          text: "The accept is on its way, and the server opens a 3-second undo window next.",
          effects: NONE,
          next: null,
          waiting: true,
        });
      }
      if (holding) {
        return at({
          key: "accept-holding",
          text: "Keep holding, because the merge is only sent once the hold reaches 2 seconds.",
          effects: fx({ hold: "keep holding" }),
          next: "hold",
        });
      }
      const back = {
        tap: "go back",
        scroll_up: "go back",
        scroll_down: "go back",
        double_tap: diff,
      };
      if (hint.startsWith("Released early")) {
        return at({
          key: "accept-released",
          text: "You let go before 2 seconds, so nothing was sent and the merge still waits.",
          effects: fx({ ...back, hold: "merge, 2 s" }),
          next: "hold",
        });
      }
      return at({
        key: "accept",
        text: "A 2-second hold here merges the exact commit that passed the tests.",
        effects: fx({ ...back, hold: "merge, 2 s" }),
        next: "hold",
      });
    }
    case "reject_confirm":
      if (hint.startsWith("Rejected")) {
        return at({
          key: "reject-sent",
          text: "The reject is on its way to the server.",
          effects: NONE,
          next: null,
          waiting: true,
        });
      }
      return at({
        key: "reject",
        text: "Rejecting closes every pull request and pages the backup on-call.",
        effects: fx({
          tap: "reject and page",
          scroll_up: BACK_TO_CARD,
          scroll_down: BACK_TO_CARD,
          double_tap: BACK_TO_CARD,
        }),
        next: "tap",
      });
    case "keep_confirm":
      if (hint.startsWith("Kept")) {
        return at({
          key: "keep-sent",
          text: "The keep is on its way to the server.",
          effects: NONE,
          next: null,
          waiting: true,
        });
      }
      return at({
        key: "keep",
        text: "Keeping leaves the merge on main and pages the backup on-call.",
        effects: fx({
          tap: "keep and page",
          scroll_up: BACK_TO_CARD,
          scroll_down: BACK_TO_CARD,
          double_tap: BACK_TO_CARD,
        }),
        next: "tap",
      });
    case "pr_detail":
      return at({
        key: "pr-detail",
        text: "This is the diff of the pull request that the hold would merge.",
        effects: fx({
          scroll_down: "next page",
          scroll_up: "previous page",
          tap: "back to the hold",
          double_tap: "back to the hold",
        }),
        next: "tap",
      });
    case "undo":
      if (hint.startsWith("Undo sent")) {
        return at({
          key: "undo-sent",
          text: "The undo is on its way to the server.",
          effects: NONE,
          next: null,
          waiting: true,
        });
      }
      return at({
        key: "undo",
        text: "The merge goes out in 3 seconds unless you undo it now.",
        effects: fx({ tap: "undo", scroll_up: "undo", scroll_down: "undo", double_tap: "undo" }),
        next: null,
        waiting: true,
      });
    case "merging":
      return at({
        key: "merging",
        text: "The server is merging the exact commit that was tested.",
        effects: TO_INBOX,
        next: null,
        waiting: true,
      });
    case "watching":
      return at({
        key: "watching",
        text: "The fix is merged, and the server watches the error rate before calling it resolved.",
        effects: TO_INBOX,
        next: null,
        waiting: true,
      });
    case "resolved":
      return at({
        key: "resolved",
        text: "The incident is resolved, with a summary in Slack and a post-mortem in Notion.",
        effects: CLOSE,
        next: null,
      });
    case "escalated":
      return at({
        key: "escalated",
        text: pageHas(page, "Rejected")
          ? "You rejected the fix, so every pull request is closed and the backup on-call is paged."
          : "The merge stays on main, and the backup on-call is paged.",
        effects: CLOSE,
        next: null,
      });
    case "rolled_back":
      return at({
        key: "rolled-back",
        text: "The rollback is merged, and the backup on-call is paged.",
        effects: CLOSE,
        next: null,
      });
    case "failed":
      return at({
        key: "failed",
        text: "Claude could not fix this one, so the backup on-call is paged.",
        effects: CLOSE,
        next: null,
      });
    default:
      return at({
        key: snap.screen,
        text: "The lens says what each input does on its bottom line.",
        effects: NONE,
        next: null,
      });
  }
}

/** The screens that close an incident, and that the console marks as an ending. */
export const ENDINGS = new Set(["resolved", "escalated", "rolled_back", "failed"]);

/** When the crash behind an incident happened: the app's crash just before its first event. */
export function crashTime(activity: readonly ActivityEvent[], incidentId: string): number | null {
  const first = activity.findIndex((e) => e.incidentId === incidentId);
  if (first === -1) return null;
  for (let i = first; i >= 0; i -= 1) {
    const event = activity[i];
    if (event?.source === "app") return event.at;
  }
  return activity[first]?.at ?? null;
}

/** When the incident's fix was merged on GitHub, if it was. */
export function mergeTime(activity: readonly ActivityEvent[], incidentId: string): number | null {
  const merge = activity.find(
    (e) =>
      e.incidentId === incidentId && e.source === "github" && e.title.startsWith("Squash-merged"),
  );
  return merge?.at ?? null;
}

/** "38 s" or "1 min 12 s". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** "0:14". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
