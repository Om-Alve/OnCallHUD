import { ArrowUpRightIcon } from "@phosphor-icons/react";
import type { ComponentProps } from "react";
import { cn } from "./cn";

type TextLinkProps = ComponentProps<"a"> & {
  /** Hide the arrow an external link carries. */
  plain?: boolean;
};

/** An inline text link. An external one opens in a new tab and carries a small arrow. */
export function TextLink({ href, className, children, plain, ...rest }: TextLinkProps) {
  const external = href?.startsWith("http") ?? false;
  return (
    <a
      href={href}
      className={cn(
        "group inline-flex items-center gap-1 rounded-[2px] font-medium text-ink underline decoration-line-strong decoration-1 underline-offset-[5px]",
        "transition-[color,text-decoration-color] duration-200 hover:text-lens hover:decoration-lens active:opacity-70",
        className,
      )}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      {...rest}
    >
      {children}
      {external && !plain ? (
        <ArrowUpRightIcon
          aria-hidden
          weight="bold"
          className="size-3.5 shrink-0 text-ink-3 transition-[transform,color] duration-200 ease-out-expo group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-lens"
        />
      ) : null}
    </a>
  );
}
