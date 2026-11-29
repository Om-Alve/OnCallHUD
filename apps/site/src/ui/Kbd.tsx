import type { ComponentProps } from "react";
import { cn } from "./cn";

/** A key cap, such as Enter or Space, for a keyboard shortcut shown on a control. */
export function Kbd({ className, ...rest }: ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-6 min-w-6 items-center justify-center rounded-control border border-line-strong",
        "bg-ground px-1.5 font-mono text-[12px] leading-none font-normal text-ink-2",
        className,
      )}
      {...rest}
    />
  );
}
