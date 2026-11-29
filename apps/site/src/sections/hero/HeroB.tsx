import { motion, useInView, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { type PointerEvent, useRef } from "react";
import { content } from "../../content";
import type { SampleName } from "../../lens";
import { LinkButton } from "../../ui/Button";
import { Container } from "../../ui/Container";
import { useLensSequence } from "../top/LensPanel";
import { LensArt } from "./b/LensArt";

const story = ["diagnosing", "cockpit", "accept", "resolved"] as const satisfies readonly [
  SampleName,
  ...SampleName[],
];
const ease = [0.16, 1, 0.3, 1] as const;
const spring = { stiffness: 60, damping: 20, mass: 0.6 };

/** The hero: the words, and one lens of the G2 seen up close with the display alive in it. */
export function HeroB() {
  const reduce = useReducedMotion() ?? false;
  const art = useRef<HTMLDivElement>(null);
  const inView = useInView(art, { amount: 0.3 });
  const current = useLensSequence(story, {
    playing: inView && !reduce,
    interval: 3400,
    loop: true,
  });

  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const sx = useSpring(px, spring);
  const sy = useSpring(py, spring);

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (reduce || event.pointerType !== "mouse") return;
    const box = event.currentTarget.getBoundingClientRect();
    px.set(((event.clientX - box.left) / box.width) * 2 - 1);
    py.set(((event.clientY - box.top) / box.height) * 2 - 1);
  };
  const onPointerLeave = () => {
    px.set(0);
    py.set(0);
  };

  const rise = (order: number) =>
    reduce
      ? {}
      : {
          initial: { opacity: 0, y: 16 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.7, ease, delay: 0.1 + order * 0.08 },
        };

  return (
    <section
      id="top"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className="relative overflow-x-clip [--lens:min(100vw,640px)] lg:min-h-[calc(100dvh-72px)] lg:[--lens:min(44vw,78svh)] xl:[--lens:clamp(520px,min(46vw,78svh),820px)]"
    >
      <Container className="relative z-10 pt-8 md:pt-14 lg:flex lg:min-h-[calc(100dvh-72px)] lg:items-center lg:py-16">
        <div className="max-w-[34rem] lg:max-w-[28rem] xl:max-w-[36rem] 2xl:max-w-[38rem]">
          <motion.h1
            {...rise(0)}
            className="text-[2.5rem] leading-[1.04] font-medium tracking-tighter text-balance text-ink md:text-5xl lg:text-[2.75rem] xl:text-[3.25rem] 2xl:text-6xl"
          >
            {content.tagline}
          </motion.h1>
          <motion.p
            {...rise(1)}
            className="mt-5 max-w-[40ch] text-lg text-pretty leading-relaxed text-ink-2 md:mt-6 md:text-xl md:leading-relaxed lg:text-lg xl:text-xl"
          >
            {content.heroSummary}
          </motion.p>
          <motion.div {...rise(2)} className="mt-8 flex flex-wrap gap-3 md:mt-9">
            <LinkButton
              href="#demo"
              size="lg"
              className="max-sm:h-11 max-sm:px-4 max-sm:text-[15px]"
            >
              Try the live demo
            </LinkButton>
            <LinkButton
              href="#films"
              variant="secondary"
              size="lg"
              className="max-sm:h-11 max-sm:px-4 max-sm:text-[15px]"
            >
              Watch the live demo
            </LinkButton>
          </motion.div>
        </div>
      </Container>

      <div
        ref={art}
        className="relative mt-6 h-[calc(var(--lens)*1.04)] md:mt-10 [--lens-x:calc(50%-var(--lens)/2)] [--lens-y:46%] lg:absolute lg:inset-0 lg:mt-0 lg:h-auto lg:[--lens-x:calc(100%-var(--lens)*1.06)] xl:[--lens-x:calc(100%-var(--lens)*1.16)] 2xl:[--lens-x:calc(100%-var(--lens)*1.08)] lg:[--lens-y:50%]"
      >
        <LensArt
          names={story}
          current={reduce ? "cockpit" : current}
          reduce={reduce}
          px={sx}
          py={sy}
        />
        <p className="absolute bottom-0 left-[calc(var(--lens-x)+var(--lens)*0.12)] font-mono text-[13px] text-ink-3 lg:top-[calc(var(--lens-y)+var(--lens)*0.53)] lg:bottom-auto">
          On the lens, at 576 x 288
        </p>
      </div>
    </section>
  );
}
