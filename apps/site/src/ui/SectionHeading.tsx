import type { ReactNode } from "react";
import { cn } from "./cn";
import { Reveal } from "./Reveal";

interface SectionHeadingProps {
  /** The id the section's `aria-labelledby` points at. */
  id: string;
  title: ReactNode;
  /** One short paragraph under the headline, at most about 25 words. */
  lede?: ReactNode;
  className?: string;
}

/** A section's headline with its paragraph stacked under it. */
export function SectionHeading({ id, title, lede, className }: SectionHeadingProps) {
  return (
    <Reveal className={cn("max-w-[40rem]", className)}>
      <h2
        id={id}
        className="text-balance text-4xl font-semibold leading-[1.05] tracking-tighter text-ink md:text-5xl"
      >
        {title}
      </h2>
      {lede ? <p className="mt-5 max-w-[58ch] text-lg leading-relaxed text-ink-2">{lede}</p> : null}
    </Reveal>
  );
}
