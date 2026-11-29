import {
  animate,
  motion,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
} from "motion/react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { content } from "../content";
import type { SampleName } from "../lens";
import { Container } from "../ui/Container";
import { cn } from "../ui/cn";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { LensPanel } from "./top/LensPanel";

type Run = readonly [SampleName, ...SampleName[]];

/** What the lens plays during each step, in order; the last page is the one it settles on. */
const runs: readonly Run[] = [
  ["standby", "diagnosing"],
  ["diagnosing", "prDetail"],
  ["cockpit"],
  ["voice", "voiceReview", "accept"],
  ["merging", "watching", "resolved"],
];
const allPages = [...new Set(runs.flat())];
const runOf = (step: number): Run => runs[step] ?? runs[0] ?? ["cockpit"];
const lastPage = (run: Run): SampleName => run[run.length - 1] ?? run[0];

/** Seconds each page of a run stays on the lens, and the least time a step is shown. */
const PAGE_SECONDS = 2.2;
const MIN_STEP_SECONDS = 3.6;
const stepSeconds = (step: number) => Math.max(runOf(step).length * PAGE_SECONDS, MIN_STEP_SECONDS);

export function HowItWorks() {
  const reduce = useReducedMotion() ?? false;
  const uid = useId();
  const steps = content.steps;

  const [active, setActive] = useState(0);
  /** Off for good once the visitor picks a step: from then on the steps only change when asked. */
  const [auto, setAuto] = useState(true);
  const [held, setHeld] = useState(false);
  const blockRef = useRef<HTMLDivElement>(null);
  const inView = useInView(blockRef, { amount: 0.5 });
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // How far through the active step's run the lens is, 0 to 1. It drives both the page on the
  // lens and the hairline that fills beside the active step.
  const progress = useMotionValue(0);
  const run = runOf(active);
  const [pageIndex, setPageIndex] = useState(0);
  useMotionValueEvent(progress, "change", (p) => {
    setPageIndex(Math.min(run.length - 1, Math.floor(p * run.length)));
  });

  const playing = !reduce && inView && !held;
  useEffect(() => {
    if (!playing || progress.get() >= 1) return;
    const controls = animate(progress, 1, {
      duration: stepSeconds(active) * (1 - progress.get()),
      ease: "linear",
      onComplete: () => {
        if (!auto) return;
        progress.set(0);
        setPageIndex(0);
        setActive((a) => (a + 1) % content.steps.length);
      },
    });
    return () => controls.stop();
  }, [playing, active, auto, progress]);

  const select = (step: number, focus = false) => {
    setAuto(false);
    if (step !== active) {
      progress.set(0);
      setPageIndex(0);
      setActive(step);
    }
    if (focus) tabRefs.current[step]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const last = steps.length - 1;
    const next: Record<string, number> = {
      ArrowDown: active === last ? 0 : active + 1,
      ArrowRight: active === last ? 0 : active + 1,
      ArrowUp: active === 0 ? last : active - 1,
      ArrowLeft: active === 0 ? last : active - 1,
      Home: 0,
      End: last,
    };
    const target = next[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target, true);
  };

  const page = reduce ? lastPage(run) : (run[pageIndex] ?? lastPage(run));
  const tabId = (i: number) => `${uid}-tab-${i}`;
  const panelId = `${uid}-panel`;

  return (
    <section id="how" aria-labelledby="how-title" className="py-20 md:py-28">
      <Container>
        <SectionHeading id="how-title" title="From the crash to the merge" />

        <Reveal className="mt-12 md:mt-16">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: hover and focus only pause the auto-advance */}
          <div
            ref={blockRef}
            className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start lg:gap-x-14"
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
            }}
          >
            <div
              role="tabpanel"
              id={panelId}
              aria-labelledby={tabId(active)}
              className="lg:col-span-7"
            >
              <LensPanel names={allPages} current={page} />
            </div>

            <div className="lg:col-span-5">
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-label="The steps of an incident"
                className="flex flex-col"
              >
                {steps.map((step, i) => {
                  const selected = i === active;
                  return (
                    <div key={step.title} className="relative pl-6">
                      {selected ? (
                        <motion.span
                          aria-hidden
                          className="absolute top-0 bottom-0 left-0 w-px origin-top bg-lens"
                          style={{ scaleY: reduce || !auto ? 1 : progress }}
                        />
                      ) : null}
                      <button
                        ref={(el) => {
                          tabRefs.current[i] = el;
                        }}
                        type="button"
                        role="tab"
                        id={tabId(i)}
                        aria-selected={selected}
                        aria-controls={panelId}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => select(i)}
                        onKeyDown={onKeyDown}
                        className={cn(
                          "-mx-2 block w-[calc(100%+1rem)] rounded-control px-2 py-2.5 text-left text-xl leading-snug font-medium tracking-tight transition-colors duration-200 md:text-2xl",
                          selected ? "text-ink" : "text-ink-3 hover:text-ink-2 active:text-ink",
                        )}
                      >
                        {step.title}
                      </button>
                      {selected ? (
                        <p className="mt-1 max-w-[44ch] pb-4 text-base leading-relaxed text-ink-2 lg:min-h-[calc(3lh+1rem)]">
                          {step.body}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <TextLink href={content.links.architecture} className="mt-8 ml-6">
                Read the architecture
              </TextLink>
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
