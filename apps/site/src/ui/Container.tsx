import type { ComponentProps } from "react";
import { cn } from "./cn";

/** The page's one content width, with its side padding. */
export function Container({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cn("mx-auto w-full max-w-[1320px] px-5 md:px-8", className)} {...rest} />;
}
