import { cn } from "../../ui/cn";

interface FigureProps {
  /** A timing from `content.timings`, such as "20-22 s". */
  value: string;
  /** Its label, a lower-case phrase that this sets as a caption. */
  label: string;
  size?: "lg" | "sm";
  /** Set the label beside the figure instead of under it, from the `sm` breakpoint up. */
  inline?: boolean;
  className?: string;
}

/** Splits a timing such as "20-22 s" into the amount and its unit. */
export function splitTiming(value: string): { amount: string; unit: string } {
  const [, amount = value, unit = ""] = /^(.*?)\s*([a-z]+)$/.exec(value) ?? [];
  return { amount, unit };
}

/** A measured time as a mono figure, its unit set small, and its label as a phrase under it. */
export function Figure({ value, label, size = "lg", inline = false, className }: FigureProps) {
  const { amount, unit } = splitTiming(value);
  const caption = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  return (
    <div className={cn(inline && "sm:flex sm:items-end sm:gap-6", className)}>
      <p
        className={cn(
          "font-mono font-medium leading-none tracking-[-0.05em] text-ink tabular-nums",
          size === "lg" ? "text-6xl md:text-7xl" : "text-4xl",
        )}
      >
        {amount}
        <span className="ml-[0.1em] text-[0.45em] font-normal tracking-normal text-ink-3">
          {unit}
        </span>
      </p>
      <p
        className={cn(
          "max-w-[30ch] leading-snug text-ink-2",
          size === "lg" ? "mt-4 text-lg" : "mt-2.5 text-[15px]",
          inline && "sm:mt-0 sm:max-w-[24ch] sm:pb-1",
        )}
      >
        {/* A hyphenated word such as "3-second" never breaks at its hyphen. */}
        {caption.split(/(\S+-\S+)/).map((part, i) =>
          i % 2 === 1 ? (
            <span key={part} className="whitespace-nowrap">
              {part}
            </span>
          ) : (
            part
          ),
        )}
      </p>
    </div>
  );
}
