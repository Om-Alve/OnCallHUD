import {
  AppWindowIcon,
  ArrowLineDownIcon,
  CaretRightIcon,
  EyeglassesIcon,
  GithubLogoIcon,
  HardDrivesIcon,
  type Icon,
  NotionLogoIcon,
  RobotIcon,
  SirenIcon,
  SlackLogoIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ActivityEvent, ActivitySource } from "../sim/contract";
import { cn } from "../ui/cn";

const SOURCES: Record<ActivitySource, { name: string; icon: Icon }> = {
  app: { name: "Demo app", icon: AppWindowIcon },
  sentry: { name: "Sentry", icon: SirenIcon },
  server: { name: "Server", icon: HardDrivesIcon },
  agent: { name: "Claude agent", icon: RobotIcon },
  github: { name: "GitHub", icon: GithubLogoIcon },
  slack: { name: "Slack", icon: SlackLogoIcon },
  notion: { name: "Notion", icon: NotionLogoIcon },
  glasses: { name: "Glasses", icon: EyeglassesIcon },
};

/** Lines kept in view below 1100 px until the visitor asks for all of them. */
const COLLAPSED = 4;

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function ActivityLog({ activity, wide }: { activity: ActivityEvent[]; wide: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [behind, setBehind] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const seen = useRef(activity.length);

  const collapsed = !wide && !showAll && activity.length > COLLAPSED;
  const shown = collapsed ? activity.slice(-COLLAPSED) : activity;
  const scrolls = wide || showAll;

  // Follow the newest line, unless the visitor has scrolled up to read an older one.
  useLayoutEffect(() => {
    const el = scroller.current;
    const added = activity.length - seen.current;
    seen.current = activity.length;
    if (el === null || !scrolls) return;
    if (activity.length === 0) {
      following.current = true;
      setBehind(0);
      return;
    }
    if (following.current) el.scrollTop = el.scrollHeight;
    else if (added > 0) setBehind((n) => n + added);
  }, [activity, scrolls]);

  const onScroll = () => {
    const el = scroller.current;
    if (el === null) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    following.current = atEnd;
    if (atEnd) setBehind(0);
  };

  const jump = () => {
    const el = scroller.current;
    if (el === null) return;
    following.current = true;
    setBehind(0);
    el.scrollTop = el.scrollHeight;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-5 pb-3">
        <h3 className="text-sm font-medium text-ink">What happened</h3>
        <span className="font-mono text-[13px] text-ink-3">
          {activity.length === 0 ? "empty" : `${activity.length} events`}
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          onScroll={onScroll}
          data-own-keys
          // A scrollable region is focusable so it can be read from the keyboard.
          tabIndex={scrolls && activity.length > 0 ? 0 : -1}
          role="log"
          aria-label="What happened"
          aria-live="off"
          className={cn(
            "overscroll-contain px-2 pb-3",
            wide &&
              "absolute inset-0 overflow-y-auto [mask-image:linear-gradient(to_bottom,transparent,black_20px)]",
            !wide && showAll && "max-h-[32rem] overflow-y-auto",
          )}
        >
          {activity.length === 0 ? (
            <Empty />
          ) : (
            <ol data-events className="flex flex-col">
              <AnimatePresence initial={false}>
                {shown.map((event) => (
                  <Row key={event.id} event={event} />
                ))}
              </AnimatePresence>
            </ol>
          )}
        </div>
        {behind > 0 && scrolls ? (
          <button
            type="button"
            onClick={jump}
            className="absolute right-4 bottom-3 inline-flex h-11 items-center gap-1.5 rounded-control border border-line-strong bg-surface-2 px-3 text-[13px] font-medium text-ink hover:border-ink-3 active:scale-[0.98]"
          >
            <ArrowLineDownIcon size={14} weight="bold" aria-hidden />
            Jump to latest
            <span className="font-mono text-lens">+{behind}</span>
          </button>
        ) : null}
      </div>
      {!wide && activity.length > COLLAPSED ? (
        <div className="border-t border-line px-5 py-3">
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            aria-expanded={showAll}
            className="inline-flex min-h-11 items-center rounded-control px-2 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink -mx-2"
          >
            {showAll ? "Show the last few" : `Show all ${activity.length}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Empty() {
  return (
    <div className="flex flex-col px-3 pt-2 pb-8">
      <ol className="flex flex-col gap-2.5" aria-hidden>
        {(["app", "agent", "github", "slack"] as const).map((source) => {
          const { icon: Glyph } = SOURCES[source];
          return (
            <li key={source} className="flex items-center gap-3 text-ink-3/50">
              <span className="font-mono text-[13px]">--:--:--</span>
              <Glyph size={15} />
              <span className="h-px flex-1 bg-line" />
            </li>
          );
        })}
      </ol>
      <p className="mt-6 max-w-[34ch] text-sm leading-relaxed text-ink-2">
        Each step lands here once a service crashes: the alert, the agent's work, the pull request,
        Slack and Notion.
      </p>
    </div>
  );
}

function Row({ event }: { event: ActivityEvent }) {
  const reduce = useReducedMotion() ?? false;
  const [open, setOpen] = useState(false);
  const id = useId();
  const source = SOURCES[event.source];
  const Glyph = source.icon;
  const time = clock.format(event.at);

  const head = (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1.5 text-[13px] text-ink-3">
        <Glyph size={14} weight="bold" aria-hidden />
        <span className="flex-1">{source.name}</span>
        <time className="font-mono tabular-nums" dateTime={new Date(event.at).toISOString()}>
          {time}
        </time>
      </span>
      <span className="text-sm leading-snug text-ink">{event.title}</span>
    </span>
  );

  return (
    <motion.li
      layout={false}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0.15 : 0.45, ease: [0.16, 1, 0.3, 1] }}
      className="border-b border-line/70 last:border-b-0"
    >
      {event.detail ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((v) => !v)}
            className="grid w-full grid-cols-[minmax(0,1fr)_1rem] items-start gap-x-2 rounded-control px-3 py-2.5 text-left hover:bg-surface-2"
          >
            {head}
            <CaretRightIcon
              size={14}
              weight="bold"
              aria-hidden
              className={cn(
                "mt-6 text-ink-3 transition-transform duration-200 motion-reduce:transition-none",
                open && "rotate-90 text-ink",
              )}
            />
            <span className="sr-only">{open ? "Hide details" : "Show details"}</span>
          </button>
          {open ? (
            <div id={id} className="px-3 pb-3">
              <Detail text={event.detail} code={event.code ?? false} />
            </div>
          ) : null}
        </>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_1rem] items-start gap-x-2 px-3 py-2.5">
          {head}
        </div>
      )}
    </motion.li>
  );
}

function lineTone(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) {
    return "text-ink-3";
  }
  if (line.startsWith("+")) return "text-lens";
  if (line.startsWith("-")) return "text-ink-3 line-through decoration-ink-3/40";
  return "text-ink-2";
}

function Detail({ text, code }: { text: string; code: boolean }) {
  if (!code) {
    return <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-ink-2">{text}</p>;
  }
  return (
    <pre className="max-h-72 overflow-auto rounded-control border border-line bg-ground p-3 font-mono text-[12.5px] leading-[1.6]">
      {text.split("\n").map((line, i) => (
        // Lines of a fixed text never move, so their index is a stable key.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <span key={i} className={cn("block min-w-max", lineTone(line))}>
          {line === "" ? " " : line}
        </span>
      ))}
    </pre>
  );
}
