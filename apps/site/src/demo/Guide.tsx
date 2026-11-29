import {
  ArrowCounterClockwiseIcon,
  CheckCircleIcon,
  type Icon,
  StopIcon,
  UserSwitchIcon,
  WarningIcon,
  WifiHighIcon,
} from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import type { DemoSnapshot } from "../sim/contract";
import { Button, LinkButton } from "../ui/Button";
import { cn } from "../ui/cn";
import { type Coach, cardIncident, clock, crashTime, duration, ENDINGS, mergeTime } from "./coach";
import { PLAY_STEPS, type PlayState } from "./player";

export interface GuideActions {
  /** Crashes the next service, closing a finished card first. */
  crashNext: { service: string; run: () => void } | null;
  regress: () => void;
  reconnect: () => void;
  stopPlaying: () => void;
  clearPlay: () => void;
}

/**
 * Under the wearer's view: one sentence on what is happening, time passing while the system works,
 * the action that has just become possible, and an ending when an incident closes.
 */
export function Guide({
  snapshot,
  said,
  play,
  actions,
}: {
  snapshot: DemoSnapshot;
  said: Coach;
  play: PlayState;
  actions: GuideActions;
}) {
  const ending = ENDINGS.has(snapshot.screen);
  const { clearPlay } = actions;

  // A note that playing stopped stays a few seconds, then gives the space back.
  useEffect(() => {
    if (play.kind !== "stopped") return;
    const timer = setTimeout(clearPlay, 6000);
    return () => clearTimeout(timer);
  }, [play, clearPlay]);

  return (
    <div data-guide={said.key} className="flex flex-col gap-3">
      {play.kind === "playing" ? <Playing step={play.step} stop={actions.stopPlaying} /> : null}
      {ending ? (
        <Ending snapshot={snapshot} actions={actions} />
      ) : (
        <Line snapshot={snapshot} said={said} actions={actions} />
      )}
      {play.kind === "stopped" ? (
        <p className="text-[13px] leading-snug text-ink-3">{play.reason}</p>
      ) : null}
      {snapshot.connection === "offline" ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-control border border-alert/40 px-3 py-2">
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-alert">
            The glasses are offline, so nothing they send reaches the server.
          </p>
          <Button variant="secondary" className="min-h-11" onClick={actions.reconnect}>
            <WifiHighIcon size={16} weight="bold" aria-hidden />
            Reconnect
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Line({
  snapshot,
  said,
  actions,
}: {
  snapshot: DemoSnapshot;
  said: Coach;
  actions: GuideActions;
}) {
  const since = useSinceCrash(snapshot, said.waiting === true);
  return (
    <div className="border-l-2 border-lens pl-3">
      <div data-coach aria-live="polite">
        <p className="text-[15px] leading-relaxed text-ink">{said.text}</p>
        {said.lens ? (
          <p className="mt-0.5 text-[13px] leading-snug text-ink-2">
            The lens says <span className="font-mono text-ink">{said.lens}</span>
          </p>
        ) : null}
      </div>
      {since !== null || snapshot.canRegress ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {since !== null ? (
            <p className="font-mono text-[13px] text-ink-3 tabular-nums">
              <span className="text-ink-2">{clock(since)}</span> since the crash
            </p>
          ) : (
            <span />
          )}
          {snapshot.canRegress ? (
            <Button variant="secondary" className="min-h-11" onClick={actions.regress}>
              <ArrowCounterClockwiseIcon size={16} weight="bold" aria-hidden />
              Make the errors come back
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Milliseconds since the crash behind the incident on the lens, ticking while `on`. */
function useSinceCrash(snapshot: DemoSnapshot, on: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  if (!on) return null;
  const id = cardIncident(snapshot.page) ?? snapshot.incidents.find((i) => i.open)?.incidentId;
  if (id === undefined) return null;
  const at = crashTime(snapshot.activity, id);
  return at === null ? null : now - at;
}

function Playing({ step, stop }: { step: number; stop: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-control border border-line-strong bg-surface-2 py-1 pr-1 pl-3">
      <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">
        Playing it for you, now {PLAY_STEPS[step] ?? "finishing"}.
      </p>
      <span className="font-mono text-[13px] text-ink-3 tabular-nums">
        {step + 1} of {PLAY_STEPS.length}
      </span>
      <Button variant="quiet" className="min-h-11 px-3" onClick={stop}>
        <StopIcon size={15} weight="bold" aria-hidden />
        Stop
      </Button>
    </div>
  );
}

function Ending({ snapshot, actions }: { snapshot: DemoSnapshot; actions: GuideActions }) {
  const reduce = useReducedMotion() ?? false;
  const id = cardIncident(snapshot.page) ?? "the incident";
  const crashed = crashTime(snapshot.activity, id);
  const merged = mergeTime(snapshot.activity, id);
  const took = crashed !== null && merged !== null ? duration(merged - crashed) : null;
  const rejected = snapshot.page.containers.some(
    (c) => c.kind === "text" && c.content.includes("Rejected"),
  );

  let icon: Icon = CheckCircleIcon;
  let good = true;
  let sentence: string;
  switch (snapshot.screen) {
    case "resolved":
      sentence = took
        ? `You took ${id} from a crash to a merged, working fix in ${took}.`
        : `You took ${id} from a crash to a merged, working fix.`;
      break;
    case "rolled_back":
      icon = ArrowCounterClockwiseIcon;
      good = false;
      sentence = took
        ? `The fix for ${id} merged ${took} after the crash, and your rollback undid it when errors returned.`
        : `Your rollback undid the merge for ${id} when its errors returned.`;
      break;
    case "escalated":
      icon = UserSwitchIcon;
      good = false;
      sentence = rejected
        ? `You turned down the fix for ${id}, so the backup on-call takes it from here.`
        : `You kept the merge for ${id} after its errors returned, so the backup on-call takes over.`;
      break;
    default:
      icon = WarningIcon;
      good = false;
      sentence = `Claude could not fix ${id}, so the backup on-call takes it from here.`;
  }
  const Glyph = icon;

  return (
    <motion.div
      data-ending={snapshot.screen}
      aria-live="polite"
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0.2 : 0.5, ease: [0.16, 1, 0.3, 1] }}
      className={cn(
        "rounded-panel border px-4 py-4 sm:px-5",
        good ? "border-lens-dim bg-[#0f1b13]" : "border-line-strong bg-surface-2",
      )}
    >
      <div className="flex items-start gap-3">
        <Glyph
          size={22}
          weight="bold"
          aria-hidden
          className={cn("mt-0.5 shrink-0", good ? "text-lens" : "text-ink-2")}
        />
        <div className="min-w-0">
          <p className="text-[17px] leading-snug font-medium text-ink">{sentence}</p>
          {took ? (
            <p className="mt-1 text-[13px] leading-snug text-ink-3">
              The time is this simulation's own, counted from the crash to the merge on GitHub.
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2 sm:pl-[34px]">
        {actions.crashNext ? (
          <Button className="min-h-11" data-next-crash onClick={actions.crashNext.run}>
            <WarningIcon size={16} weight="bold" aria-hidden />
            Crash {actions.crashNext.service}
          </Button>
        ) : null}
        {snapshot.canRegress ? (
          <Button variant="secondary" className="min-h-11" onClick={actions.regress}>
            Make the errors come back
          </Button>
        ) : null}
        <LinkButton variant="quiet" href="#films" className="min-h-11">
          Watch the live demo
        </LinkButton>
      </div>
    </motion.div>
  );
}
