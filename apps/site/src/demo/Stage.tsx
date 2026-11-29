import { PlayIcon, WarningIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LENS_HEIGHT, LENS_WIDTH, LensView } from "../lens";
import { media, type Rect } from "../media";
import type { DemoSnapshot } from "../sim/contract";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { HOLD_MS, type Ring } from "./ring";

const g2 = media.even.g2Front;
const pct = (n: number, of: number) => `${(n / of) * 100}%`;

function rectStyle(r: Rect) {
  return {
    left: pct(r.x, g2.width),
    top: pct(r.y, g2.height),
    width: pct(r.width, g2.width),
    height: pct(r.height, g2.height),
  };
}

interface Leader {
  w: number;
  h: number;
  a: [number, number, number, number];
  b: [number, number, number, number];
}

/** Two hairlines from the display in the lens down to the wearer's view, so the big panel reads as
 * a magnification of that small rectangle. */
function useLeaders(
  wrap: RefObject<HTMLElement | null>,
  hud: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
): Leader | null {
  const [leader, setLeader] = useState<Leader | null>(null);
  useLayoutEffect(() => {
    const w = wrap.current;
    const h = hud.current;
    const p = panel.current;
    if (!w || !h || !p) return;
    const measure = () => {
      const o = w.getBoundingClientRect();
      const r = h.getBoundingClientRect();
      const q = p.getBoundingClientRect();
      setLeader({
        w: o.width,
        h: o.height,
        a: [r.left - o.left, r.bottom - o.top, q.left - o.left, q.top - o.top],
        b: [r.right - o.left, r.bottom - o.top, q.right - o.left, q.top - o.top],
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(w);
    observer.observe(p);
    return () => observer.disconnect();
  }, [wrap, hud, panel]);
  return leader;
}

/** A press on the wearer's view longer than this is a hold; shorter, a tap on release. */
const PRESS_IS_HOLD_MS = 250;

export interface Start {
  /** The service the start crashes, such as "checkout-api". */
  service: string;
  crash: () => void;
  play: () => void;
}

export function Stage({
  snapshot,
  lit,
  ring,
  start,
}: {
  snapshot: DemoSnapshot;
  lit: boolean;
  ring: Ring;
  /** Shown on the wearer's view while all is clear: the first move. */
  start: Start | null;
}) {
  const reduce = useReducedMotion() ?? false;
  const wrap = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leader = useLeaders(wrap, hud, panel);
  const fade = { duration: reduce ? 0 : 0.6, ease: [0.16, 1, 0.3, 1] as const };
  const offline = snapshot.connection === "offline";
  const touch = useLensTouch(ring);

  return (
    <div ref={wrap} className="relative">
      {/* The glasses, with the live lens composited into the display's rectangle. */}
      <div className="relative mx-auto w-[78%] max-w-[500px] sm:w-[66%]">
        {g2.src ? (
          <img
            src={g2.src}
            width={g2.width}
            height={g2.height}
            alt={g2.alt}
            draggable={false}
            className="relative block h-auto w-full select-none brightness-[1.3] contrast-[1.05] drop-shadow-[0_18px_22px_rgba(0,0,0,0.6)]"
          />
        ) : (
          <div style={{ aspectRatio: `${g2.width} / ${g2.height}` }} />
        )}
        <motion.div
          aria-hidden
          className="pointer-events-none absolute"
          style={{
            ...rectStyle(g2.hud),
            background:
              "radial-gradient(closest-side, rgba(70,236,124,0.22), rgba(70,236,124,0.06) 70%, transparent)",
            scale: 1.5,
          }}
          initial={false}
          animate={{ opacity: lit ? 1 : 0 }}
          transition={fade}
        />
        <div ref={hud} className="absolute" style={rectStyle(g2.hud)}>
          <LensView
            page={snapshot.page}
            className="h-full w-full"
            style={{ mixBlendMode: "screen" }}
            label="The display in the glasses"
          />
          <span
            aria-hidden
            className={cn(
              "absolute inset-0 border transition-colors duration-500",
              lit ? "border-lens-dim/70" : "border-line-strong/60",
            )}
          />
        </div>
      </div>

      {leader ? (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-visible"
          width={leader.w}
          height={leader.h}
        >
          {[leader.a, leader.b].map(([x1, y1, x2, y2]) => (
            <line
              key={`${x1}-${x2}`}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              strokeWidth={1}
              className={cn(
                "transition-[stroke] duration-500",
                lit ? "stroke-lens-dim/70" : "stroke-line-strong",
              )}
            />
          ))}
        </svg>
      ) : null}

      {/* The wearer's view: the same page, large, on true black. A click is a tap of the ring and a
          press and hold is a hold. */}
      <figure className="relative mt-8 sm:mt-12">
        <div
          ref={panel}
          role="application"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the lens takes the ring's keys when focused
          tabIndex={0}
          data-lens-focus
          aria-label="The lens. Click to tap and press to hold; the keys are Enter, D, the arrows and Space."
          onPointerDown={touch.down}
          onPointerUp={touch.up}
          onPointerCancel={touch.cancel}
          onPointerLeave={touch.cancel}
          onContextMenu={(e) => e.preventDefault()}
          style={{ touchAction: "pan-y", WebkitUserSelect: "none" }}
          className={cn(
            "relative cursor-pointer select-none border bg-black outline-offset-4 transition-[border-color] duration-500 [-webkit-touch-callout:none]",
            offline ? "border-alert/40" : lit ? "border-lens-dim/60" : "border-line",
          )}
        >
          <Corners />
          <LensView page={snapshot.page} className="pointer-events-none w-full" />
          <AnimatePresence>
            {start ? <StartOverlay key="start" start={start} reduce={reduce} /> : null}
          </AnimatePresence>
          {touch.ripple ? <Ripple key={touch.ripple.n} at={touch.ripple} reduce={reduce} /> : null}
          <HoldEdge since={ring.holdSince} />
        </div>
        <figcaption className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px] text-ink-3">
          <span>
            <span className="font-mono">The wearer's view</span>
            <span className="font-mono tabular-nums">
              , {LENS_WIDTH} x {LENS_HEIGHT}
            </span>
          </span>
          <span>Touch the lens to tap, or press and hold it to hold.</span>
        </figcaption>
      </figure>
    </div>
  );
}

/** Taps and holds on the wearer's view. A press is a tap when it ends quickly; held longer, it
 * becomes a hold that ends on release, as on the ring. */
function useLensTouch(ring: Ring) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holding = useRef(false);
  const [ripple, setRipple] = useState<{ x: number; y: number; n: number } | null>(null);
  const count = useRef(0);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const fromControl = (e: ReactPointerEvent) =>
    (e.target as HTMLElement).closest("button, a, input");

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || fromControl(e)) return;
    const box = e.currentTarget.getBoundingClientRect();
    count.current += 1;
    setRipple({ x: e.clientX - box.left, y: e.clientY - box.top, n: count.current });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      holding.current = true;
      ring.holdStart("user");
    }, PRESS_IS_HOLD_MS);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      if (!fromControl(e)) ring.press("tap", "user");
    } else if (holding.current) {
      holding.current = false;
      ring.holdEnd("user");
    }
  };
  const cancel = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (holding.current) {
      holding.current = false;
      ring.holdEnd("user");
    }
  };
  return { down, up, cancel, ripple };
}

function Ripple({ at, reduce }: { at: { x: number; y: number }; reduce: boolean }) {
  return (
    <motion.span
      aria-hidden
      className="pointer-events-none absolute size-14 rounded-full border border-lens"
      style={{ left: at.x - 28, top: at.y - 28 }}
      initial={{ opacity: 0.8, scale: reduce ? 1 : 0.4 }}
      animate={{ opacity: 0, scale: reduce ? 1 : 1.2 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
    />
  );
}

/** The hold's 2 seconds, filling along the bottom edge of the wearer's view. */
function HoldEdge({ since }: { since: number | null }) {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (since === null) return;
    let frame = 0;
    const tick = () => {
      const held = performance.now() - since;
      if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, held / HOLD_MS)})`;
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [since]);
  if (since === null) return null;
  return (
    <span aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-px h-[3px]">
      <span
        ref={bar}
        className="absolute inset-0 origin-left bg-lens"
        style={{ transform: "scaleX(0)" }}
      />
    </span>
  );
}

function StartOverlay({ start, reduce }: { start: Start; reduce: boolean }) {
  return (
    <motion.div
      className="absolute inset-0 grid place-items-center p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduce ? 0 : 0.35 }}
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="hidden max-w-[34ch] text-[15px] leading-relaxed text-ink-2 sm:block">
          Start with a crash and watch the alert land on these glasses.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <Button size="lg" data-start="crash" onClick={start.crash} className="min-h-11">
            <WarningIcon size={18} weight="bold" aria-hidden />
            Crash {start.service}
          </Button>
          <Button
            size="lg"
            variant="quiet"
            data-start="play"
            onClick={start.play}
            className="min-h-11 border border-line-strong"
          >
            <PlayIcon size={18} weight="bold" aria-hidden />
            Play it for me
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

function Corners() {
  const tick = "pointer-events-none absolute size-3 border-ink-3/70";
  return (
    <>
      <span aria-hidden className={cn(tick, "-top-px -left-px border-t border-l")} />
      <span aria-hidden className={cn(tick, "-top-px -right-px border-t border-r")} />
      <span aria-hidden className={cn(tick, "-bottom-px -left-px border-b border-l")} />
      <span aria-hidden className={cn(tick, "-right-px -bottom-px border-r border-b")} />
    </>
  );
}
