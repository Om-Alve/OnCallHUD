import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { LensView, type SampleName, samplePages } from "../../lens";
import { cn } from "../../ui/cn";

interface LensPanelProps {
  /** Every page the panel may show; they are stacked so a change is a crossfade. */
  names: readonly SampleName[];
  current: SampleName;
  className?: string;
}

/** The lens on true black: a sharp rectangle with the pages crossfading inside it. */
export function LensPanel({ names, current, className }: LensPanelProps) {
  return (
    <div className={cn("relative grid bg-black outline outline-1 outline-line", className)}>
      {names.map((name) => {
        const shown = name === current;
        return (
          <motion.div
            key={name}
            aria-hidden={!shown}
            className="col-start-1 row-start-1"
            initial={false}
            animate={{ opacity: shown ? 1 : 0 }}
            transition={{ duration: 0.35, ease: "easeOut" }}
          >
            <LensView page={samplePages[name]} style={{ mixBlendMode: "screen" }} />
          </motion.div>
        );
      })}
    </div>
  );
}

/**
 * Steps through `names` every `interval` ms while `playing`, from the first again whenever the
 * list changes. Without `loop` it stops on the last page. Stopped, it holds the page it is on.
 */
export function useLensSequence(
  names: readonly [SampleName, ...SampleName[]],
  { playing, interval, loop }: { playing: boolean; interval: number; loop: boolean },
): SampleName {
  const [state, setState] = useState({ names, index: 0 });
  if (state.names !== names) setState({ names, index: 0 });
  const index = state.names === names ? state.index : 0;
  const atEnd = !loop && index === names.length - 1;

  useEffect(() => {
    if (!playing || atEnd || names.length < 2) return;
    const timer = setInterval(
      () => setState((s) => ({ names: s.names, index: (s.index + 1) % s.names.length })),
      interval,
    );
    return () => clearInterval(timer);
  }, [names, playing, interval, atEnd]);

  return names[index] ?? names[0];
}
