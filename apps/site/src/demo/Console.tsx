import { ArrowCounterClockwiseIcon, WifiHighIcon, WifiSlashIcon } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { content } from "../content";
import type { CrashOption, Demo, DemoSnapshot } from "../sim/contract";
import { Button } from "../ui/Button";
import { Container } from "../ui/Container";
import { cn } from "../ui/cn";
import { ActivityLog } from "./ActivityLog";
import { BreakPanel } from "./BreakPanel";
import { cardIncident, coach, ENDINGS, lensIsDark } from "./coach";
import { Guide } from "./Guide";
import { LensDock } from "./LensDock";
import { usePlayer } from "./player";
import { type Ring, RingControls, useRing } from "./ring";
import { Stage } from "./Stage";

const WIDE = "(min-width: 1100px)";

function useWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

const ease = [0.16, 1, 0.3, 1] as const;

/** The section: the heading, the instrument and the note on what it is. */
export function DemoSection({ demo }: { demo: Demo }) {
  const reduce = useReducedMotion() ?? false;
  const rise = (order: number) =>
    reduce
      ? {}
      : {
          initial: { opacity: 0, y: 16 },
          whileInView: { opacity: 1, y: 0 },
          viewport: { once: true, margin: "-80px" },
          transition: { duration: 0.6, ease, delay: order * 0.08 },
        };

  return (
    <section id="demo" aria-labelledby="demo-title" className="scroll-mt-16 py-20 md:py-28">
      <Container>
        <motion.div {...rise(0)} className="max-w-[46rem]">
          <h2
            id="demo-title"
            className="text-4xl leading-[1.05] font-medium tracking-tighter text-balance text-ink md:text-5xl"
          >
            Crash a service and <span className="text-lens">fix it from the lens</span>
          </h2>
          <p className="mt-4 max-w-[60ch] leading-relaxed text-ink-2">
            Break the demo app, watch the alert reach the glasses, and approve Claude's fix with the
            ring, the way the on-call engineer would.
          </p>
        </motion.div>
        <motion.div {...rise(1)} className="mt-10 md:mt-12">
          <Console demo={demo} />
          <p className="mt-4 max-w-[80ch] text-[13px] leading-relaxed text-ink-3">
            {content.simulatorNote}{" "}
            <a
              href="#films"
              className="rounded-[2px] font-medium text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink hover:decoration-ink-3"
            >
              Watch the live demo
            </a>
          </p>
        </motion.div>
      </Container>
    </section>
  );
}

/** The instrument itself. It takes the demo as a prop so a sandbox can drive it with a stand-in. */
export function Console({ demo }: { demo: Demo }) {
  const snapshot = useSyncExternalStore(demo.subscribe, demo.getSnapshot, demo.getSnapshot);
  const wide = useWide();
  const [transcript, setTranscript] = useState(demo.defaultTranscript);

  const ringRef = useRef<Ring | null>(null);
  const player = usePlayer(demo, ringRef);
  const { stop, playing } = player;
  const touched = useCallback(() => {
    if (playing) stop("You took over, so the rest of the incident is yours.");
  }, [playing, stop]);
  const ring = useRing(demo, touched);
  ringRef.current = ring;

  const updateTranscript = (text: string) => {
    touched();
    setTranscript(text);
    demo.setTranscript(text);
  };
  useEffect(() => {
    demo.setTranscript(demo.defaultTranscript);
  }, [demo]);

  const said = coach(snapshot, ring.holdSince !== null);
  const lit = !lensIsDark(snapshot.page);
  const keyHold = useRef<string | null>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const open = snapshot.incidents.filter((i) => i.open);

  /** A crash from the visitor. A finished card is closed first with a tap, as the wearer would,
   * so the new alert comes up on the lens instead of waiting behind it. */
  const crash = (option: CrashOption) => {
    touched();
    if (!ENDINGS.has(demo.getSnapshot().screen)) {
      demo.crash(option.id);
      return;
    }
    ring.press("tap", "user");
    // The crash waits for the card to close, or its alert would land behind the finished card.
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      unsubscribe();
      clearTimeout(timer);
      demo.crash(option.id);
    };
    const unsubscribe = demo.subscribe(() => {
      if (!ENDINGS.has(demo.getSnapshot().screen)) go();
    });
    const timer = setTimeout(go, 1500);
  };
  const regress = () => {
    touched();
    demo.errorsAfterMerge();
  };
  const setOnline = (online: boolean) => {
    touched();
    demo.setOnline(online);
  };
  const reset = () => {
    touched();
    demo.reset();
  };
  const play = () => player.play(transcript.trim() || demo.defaultTranscript);

  const first = demo.crashes[0];
  const start =
    first !== undefined &&
    snapshot.screen === "standby" &&
    snapshot.connection === "online" &&
    open.length === 0 &&
    !playing
      ? { service: first.service, crash: () => crash(first), play }
      : null;

  // After an ending, the next crash is a service that is not the one just closed and not open.
  const closed = snapshot.incidents.find((i) => i.incidentId === cardIncident(snapshot.page));
  const next =
    demo.crashes.find(
      (c) => c.service !== closed?.service && !open.some((i) => i.service === c.service),
    ) ?? first;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    const ringName = target.closest<HTMLElement>("[data-ring]")?.dataset.ring;
    const onHold = ringName === "hold";
    const onControl = target.closest("button, a, summary") !== null;
    switch (e.key) {
      case "Enter":
      case " ": {
        // On any other button, Enter and Space press that button.
        if (onControl && !onHold) return;
        e.preventDefault();
        if (e.repeat) return;
        if (e.key === " " || onHold) {
          keyHold.current = e.key;
          ring.holdStart("user");
        } else ring.press("tap", "user");
        return;
      }
      case "d":
      case "D":
        e.preventDefault();
        if (!e.repeat) ring.press("double_tap", "user");
        return;
      case "ArrowUp":
      case "ArrowDown":
        if (target.closest("[data-own-keys]")) return;
        e.preventDefault();
        ring.press(e.key === "ArrowUp" ? "scroll_up" : "scroll_down", "user");
        return;
    }
  };
  const onKeyUp = (e: KeyboardEvent<HTMLDivElement>) => {
    if (keyHold.current !== null && e.key === keyHold.current) {
      keyHold.current = null;
      e.preventDefault();
      ring.holdEnd("user");
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard shortcuts for the controls inside
    <div
      ref={consoleRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={(e) => {
        if (keyHold.current !== null && !e.currentTarget.contains(e.relatedTarget as Node)) {
          keyHold.current = null;
          ring.holdEnd("user");
        }
      }}
      data-demo-console
      data-screen={snapshot.screen}
      data-connection={snapshot.connection}
      data-coach-key={said.key}
      className="rounded-panel border border-line bg-surface"
    >
      <StatusStrip snapshot={snapshot} setOnline={setOnline} reset={reset} />
      {wide ? null : <LensDock page={snapshot.page} text={said.text} consoleRef={consoleRef} />}
      <div className="grid grid-cols-1 min-[1100px]:grid-cols-[minmax(0,1fr)_300px] min-[1320px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 px-4 pt-6 pb-6 sm:px-8">
          <div className="mx-auto flex max-w-[720px] flex-col gap-5">
            <Stage snapshot={snapshot} lit={lit} ring={ring} start={start} />
            <Guide
              snapshot={snapshot}
              said={said}
              play={player.state}
              actions={{
                crashNext: next ? { service: next.service, run: () => crash(next) } : null,
                regress,
                reconnect: () => setOnline(true),
                stopPlaying: () => stop("Playing stopped, so the incident is yours from here."),
                clearPlay: player.clear,
              }}
            />
            <div className="border-t border-line pt-5">
              <RingControls
                ring={ring}
                said={said}
                mic={{
                  transcript,
                  onChange: updateTranscript,
                  relevant: said.effects.hold === "say a change" || said.key.startsWith("voice"),
                  open: snapshot.micOpen,
                }}
              />
            </div>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col border-t border-line min-[1100px]:border-t-0 min-[1100px]:border-l">
          <BreakPanel demo={demo} snapshot={snapshot} crash={crash} regress={regress} />
          <div className="flex min-h-0 flex-1 flex-col border-t border-line min-[1100px]:h-0">
            <ActivityLog activity={snapshot.activity} wide={wide} />
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusStrip({
  snapshot,
  setOnline,
  reset,
}: {
  snapshot: DemoSnapshot;
  setOnline: (online: boolean) => void;
  reset: () => void;
}) {
  const open = snapshot.incidents.filter((i) => i.open).length;
  const { connection } = snapshot;
  const online = connection !== "offline";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-0 border-b border-line py-1.5 pr-2 pl-4 font-mono text-[13px] sm:gap-x-5 sm:pl-6">
      <span className="inline-flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-1.5",
            connection === "online"
              ? "bg-lens"
              : connection === "offline"
                ? "bg-alert"
                : "bg-lens-dim",
          )}
        />
        <span className={connection === "offline" ? "text-alert" : "text-ink-2"}>
          {connection === "online"
            ? "Glasses online"
            : connection === "offline"
              ? "Glasses offline"
              : "Connecting"}
        </span>
      </span>
      <span className="text-ink-3">
        screen <span className="text-ink-2">{snapshot.screen}</span>
      </span>
      <span className="text-ink-3">
        open <span className={open > 0 ? "text-lens" : "text-ink-2"}>{open}</span>
      </span>
      <span className="ml-auto flex items-center font-sans">
        <Button
          variant="quiet"
          className="min-h-11 px-3 text-[13px]"
          onClick={() => setOnline(!online)}
        >
          {online ? (
            <WifiSlashIcon size={15} weight="bold" aria-hidden />
          ) : (
            <WifiHighIcon size={15} weight="bold" aria-hidden />
          )}
          {online ? "Cut the connection" : "Reconnect"}
        </Button>
        <Button variant="quiet" className="min-h-11 px-3 text-[13px]" onClick={reset}>
          <ArrowCounterClockwiseIcon size={15} weight="bold" aria-hidden />
          Reset
        </Button>
      </span>
    </div>
  );
}
