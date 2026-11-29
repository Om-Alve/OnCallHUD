import {
  ArrowDownIcon,
  ArrowUpIcon,
  CursorClickIcon,
  HandGrabbingIcon,
  HandTapIcon,
  type Icon,
  MicrophoneIcon,
} from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { media } from "../media";
import type { Demo } from "../sim/contract";
import { cn } from "../ui/cn";
import { Kbd } from "../ui/Kbd";
import type { Coach, RingControl } from "./coach";

/** The 2-second hold that accepts a merge, as the protocol has it (HOLD_TO_ACCEPT_MS). */
export const HOLD_MS = 2000;

/** Who pressed: the visitor, or "Play it for me". */
export type By = "user" | "player";

type Press = "tap" | "double_tap" | "scroll_up" | "scroll_down";

export interface Ring {
  press(input: Press, by: By): void;
  holdStart(by: By): void;
  holdEnd(by: By): void;
  /** When the current hold began (performance.now()), or null. */
  holdSince: number | null;
  /** The last control pressed, with a counter so the same one pressed twice flashes twice. */
  flash: { control: RingControl; n: number; by: By } | null;
}

/** The ring's state for the console: one hold at a time, and a flash per press. */
export function useRing(demo: Demo, onUser: () => void): Ring {
  const [holdSince, setHoldSince] = useState<number | null>(null);
  const [flash, setFlash] = useState<Ring["flash"]>(null);
  const holding = useRef(false);
  const count = useRef(0);
  const userRef = useRef(onUser);
  userRef.current = onUser;

  const mark = useCallback((control: RingControl, by: By) => {
    count.current += 1;
    setFlash({ control, n: count.current, by });
    if (by === "user") userRef.current();
  }, []);

  const press = useCallback(
    (input: Press, by: By) => {
      mark(input, by);
      demo.input(input);
    },
    [demo, mark],
  );
  const holdStart = useCallback(
    (by: By) => {
      if (holding.current) return;
      holding.current = true;
      mark("hold", by);
      setHoldSince(performance.now());
      demo.input("hold_start");
    },
    [demo, mark],
  );
  const holdEnd = useCallback(
    (_by: By) => {
      if (!holding.current) return;
      holding.current = false;
      setHoldSince(null);
      demo.input("hold_end");
    },
    [demo],
  );

  // A hold never outlives the page losing focus: the release would never arrive.
  useEffect(() => {
    const release = () => holdEnd("user");
    window.addEventListener("blur", release);
    return () => window.removeEventListener("blur", release);
  }, [holdEnd]);

  return { press, holdStart, holdEnd, holdSince, flash };
}

interface ControlSpec {
  control: Exclude<RingControl, "hold">;
  label: string;
  key: string;
  shortcut: string;
  icon: Icon;
}

const PRESSES: ControlSpec[] = [
  { control: "scroll_up", label: "Scroll up", key: "↑", shortcut: "ArrowUp", icon: ArrowUpIcon },
  { control: "tap", label: "Tap", key: "Enter", shortcut: "Enter", icon: HandTapIcon },
  {
    control: "scroll_down",
    label: "Scroll down",
    key: "↓",
    shortcut: "ArrowDown",
    icon: ArrowDownIcon,
  },
  { control: "double_tap", label: "Double tap", key: "D", shortcut: "D", icon: CursorClickIcon },
];

type Tone = "next" | "live" | "quiet";

function toneOf(control: RingControl, said: Coach): Tone {
  if (said.next === control) return "next";
  return said.effects[control] === null ? "quiet" : "live";
}

const controlBase =
  "relative flex w-full select-none flex-col justify-center gap-0.5 overflow-hidden rounded-control border px-3 py-2 " +
  "text-left transition-[border-color,background-color] duration-200 ease-out-expo " +
  "active:bg-[#202b23] [-webkit-touch-callout:none]";

const tones: Record<Tone, string> = {
  next: "border-lens bg-[#13201a] hover:bg-[#182a1f]",
  live: "border-line-strong bg-surface-2 hover:bg-[#1b241e]",
  quiet: "border-line bg-transparent hover:bg-surface-2",
};

/** A short wash of the accent over a control the moment it is pressed. */
function Flash({ n }: { n: number }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.span
      key={n}
      aria-hidden
      className="pointer-events-none absolute inset-0 bg-lens"
      initial={{ opacity: 0.32 }}
      animate={{ opacity: 0 }}
      transition={{ duration: reduce ? 0.25 : 0.6, ease: [0.16, 1, 0.3, 1] }}
    />
  );
}

/** The name of a control, its key, and what it does on the screen the lens shows. */
function Face({
  icon: Glyph,
  label,
  keyCap,
  effect,
  tone,
}: {
  icon: Icon;
  label: string;
  keyCap: string;
  effect: string | null;
  tone: Tone;
}) {
  return (
    <>
      <span className="relative flex items-center gap-2">
        <Glyph
          size={15}
          weight="bold"
          aria-hidden
          className={tone === "quiet" ? "text-ink-3" : "text-lens"}
        />
        <span
          className={cn(
            "flex-1 text-sm font-medium whitespace-nowrap",
            tone === "quiet" ? "text-ink-2" : "text-ink",
          )}
        >
          {label}
        </span>
        <Kbd>{keyCap}</Kbd>
      </span>
      <span
        className={cn(
          "relative truncate text-[13px] leading-snug",
          tone === "next" ? "text-lens" : tone === "live" ? "text-ink-2" : "text-ink-3",
        )}
      >
        {effect ?? "nothing here"}
      </span>
    </>
  );
}

export interface Mic {
  transcript: string;
  onChange: (text: string) => void;
  /** A hold would start a voice tweak now, or the voice screen is up. */
  relevant: boolean;
  /** The microphone is recording. */
  open: boolean;
}

export function RingControls({ ring, said, mic }: { ring: Ring; said: Coach; mic: Mic }) {
  const ringImg = media.even.r1Ring;
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-5 @[600px]:grid-cols-[84px_minmax(0,1fr)] @[600px]:items-start">
        <div className="hidden pt-1 @[600px]:block">
          {ringImg.src ? (
            <img
              src={ringImg.src}
              width={ringImg.width}
              height={ringImg.height}
              alt={ringImg.alt}
              className="h-auto w-full select-none drop-shadow-[0_12px_18px_rgba(0,0,0,0.55)]"
              draggable={false}
            />
          ) : null}
          <p className="mt-2 text-center font-mono text-[13px] text-ink-3">Even R1</p>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <fieldset className="m-0 grid min-w-0 grid-cols-2 gap-2 border-0 p-0 @[520px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)]">
            <legend className="sr-only">The R1 ring</legend>
            {PRESSES.map((spec, i) => {
              const tone = toneOf(spec.control, said);
              return (
                <button
                  key={spec.control}
                  type="button"
                  data-ring={spec.control}
                  data-tone={tone}
                  aria-keyshortcuts={spec.shortcut}
                  aria-description={said.effects[spec.control] ?? "does nothing on this screen"}
                  onClick={() => ring.press(spec.control, "user")}
                  className={cn(
                    controlBase,
                    "min-h-14",
                    tones[tone],
                    i % 2 === 0 ? "@[520px]:col-start-1" : "@[520px]:col-start-2",
                    i < 2 ? "@[520px]:row-start-1" : "@[520px]:row-start-2",
                  )}
                >
                  {ring.flash?.control === spec.control ? <Flash n={ring.flash.n} /> : null}
                  <Face
                    icon={spec.icon}
                    label={spec.label}
                    keyCap={spec.key}
                    effect={said.effects[spec.control]}
                    tone={tone}
                  />
                </button>
              );
            })}
            <HoldControl ring={ring} said={said} />
          </fieldset>
          <MicField mic={mic} />
        </div>
      </div>
    </div>
  );
}

function HoldControl({ ring, said }: { ring: Ring; said: Coach }) {
  const fill = useRef<HTMLSpanElement>(null);
  const [seconds, setSeconds] = useState("0.0");
  const since = ring.holdSince;

  useEffect(() => {
    const el = fill.current;
    if (since === null) {
      if (el) el.style.transform = "scaleX(0)";
      return;
    }
    let frame = 0;
    let shown = "";
    const tick = () => {
      const held = performance.now() - since;
      if (el) el.style.transform = `scaleX(${Math.min(1, held / HOLD_MS)})`;
      const s = (held / 1000).toFixed(1);
      if (s !== shown) {
        shown = s;
        setSeconds(s);
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [since]);

  const held = since !== null;
  const tone: Tone = held ? "next" : toneOf("hold", said);
  const end = () => ring.holdEnd("user");
  return (
    <button
      type="button"
      data-ring="hold"
      data-tone={tone}
      aria-keyshortcuts="Space"
      aria-pressed={held}
      aria-description={said.effects.hold ?? "does nothing on this screen"}
      aria-label={held ? `Hold, held for ${seconds} seconds` : "Hold"}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.focus();
        ring.holdStart("user");
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={end}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.preventDefault()}
      style={{ touchAction: "none", WebkitUserSelect: "none" }}
      className={cn(
        controlBase,
        "col-span-2 min-h-[4.5rem] justify-between gap-2 py-2.5 @[520px]:col-span-1 @[520px]:col-start-3 @[520px]:row-span-2 @[520px]:row-start-1",
        tones[tone],
      )}
    >
      {ring.flash?.control === "hold" ? <Flash n={ring.flash.n} /> : null}
      <span className="flex flex-col gap-0.5">
        <Face
          icon={HandGrabbingIcon}
          label={held ? "Holding" : "Hold"}
          keyCap="Space"
          effect={said.effects.hold}
          tone={tone}
        />
      </span>
      <span className="relative flex flex-col gap-1.5">
        <span
          aria-hidden
          className="flex items-baseline justify-between font-mono text-[13px] tabular-nums"
        >
          <span className={held ? "text-lens" : "text-ink-3"}>
            {held ? `${seconds} s` : "press and hold"}
          </span>
          <span className="text-ink-3">2 s</span>
        </span>
        <span aria-hidden className="relative block h-1 w-full overflow-hidden bg-line-strong">
          <span
            ref={fill}
            className="absolute inset-0 origin-left bg-lens"
            style={{ transform: "scaleX(0)" }}
          />
        </span>
      </span>
    </button>
  );
}

/** The simulator's microphone: what it hears on the next voice hold. It sits with Hold, and it
 * steps forward when a hold would speak. */
function MicField({ mic }: { mic: Mic }) {
  const id = useId();
  const help = useId();
  return (
    <div
      className={cn(
        "grid gap-1.5 rounded-control border px-3 py-2.5 transition-[border-color] duration-300",
        mic.open ? "border-lens" : mic.relevant ? "border-lens-dim" : "border-line",
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          "inline-flex items-center gap-2 text-[13px] font-medium",
          mic.relevant || mic.open ? "text-ink" : "text-ink-2",
        )}
      >
        <MicrophoneIcon
          size={15}
          weight="bold"
          aria-hidden
          className={mic.open ? "text-lens" : mic.relevant ? "text-lens" : "text-ink-3"}
        />
        What the microphone hears
      </label>
      <input
        id={id}
        type="text"
        value={mic.transcript}
        aria-describedby={help}
        onChange={(e) => mic.onChange(e.target.value)}
        spellCheck={false}
        className="h-11 w-full rounded-control border border-line-strong bg-ground px-3 font-mono text-[13px] text-ink focus:border-lens-dim"
      />
      <p id={help} className="text-[13px] leading-snug text-ink-3">
        {mic.open
          ? "The microphone is hearing these words until you let go."
          : "Holding the ring on an incident card speaks these words as a change to the fix."}
      </p>
    </div>
  );
}
