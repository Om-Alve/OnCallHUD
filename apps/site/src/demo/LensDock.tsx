import { type RefObject, useEffect, useState } from "react";
import { LensView } from "../lens";
import type { Page } from "../sim/contract";

/**
 * On a narrow screen the controls sit below the wearer's view, so pressing one would happen with
 * the lens out of sight. While the console is on screen and the wearer's view is not, the lens is
 * docked under the nav. Tapping it goes back to the full view.
 */
export function LensDock({
  page,
  text,
  consoleRef,
}: {
  page: Page;
  /** The coach's sentence, so the dock says what is happening as well as showing it. */
  text: string;
  consoleRef: RefObject<HTMLElement | null>;
}) {
  const [docked, setDocked] = useState(false);

  useEffect(() => {
    const root = consoleRef.current;
    const view = root?.querySelector<HTMLElement>("[data-lens-focus]");
    if (!root || !view) return;
    let consoleSeen = false;
    let viewSeen = true;
    const update = () => setDocked(consoleSeen && !viewSeen);
    // The console counts as on screen while any of it is below the nav and above the fold's last
    // third; the wearer's view counts as seen while most of it is.
    const onConsole = new IntersectionObserver(
      ([entry]) => {
        consoleSeen = entry?.isIntersecting ?? false;
        update();
      },
      { rootMargin: "-64px 0px -35% 0px" },
    );
    const onView = new IntersectionObserver(
      ([entry]) => {
        viewSeen = (entry?.intersectionRatio ?? 0) >= 0.6;
        update();
      },
      { rootMargin: "-64px 0px 0px 0px", threshold: [0, 0.6, 1] },
    );
    onConsole.observe(root);
    onView.observe(view);
    return () => {
      onConsole.disconnect();
      onView.disconnect();
    };
  }, [consoleRef]);

  if (!docked) return null;
  return (
    <div className="fixed inset-x-0 top-16 z-30 border-b border-line-strong bg-ground md:top-[72px] min-[1100px]:hidden">
      <div className="mx-auto flex max-w-[720px] items-center gap-3 px-3 py-2">
        <button
          type="button"
          aria-label="Back to the wearer's view"
          onClick={() =>
            consoleRef.current
              ?.querySelector("[data-lens-focus]")
              ?.scrollIntoView({ block: "center", behavior: "smooth" })
          }
          className="w-[52%] max-w-[300px] shrink-0 border border-line bg-black p-1"
        >
          <LensView page={page} glow={false} className="w-full" />
        </button>
        <p aria-hidden className="min-w-0 text-[13px] leading-snug text-ink-2">
          {text}
        </p>
      </div>
    </div>
  );
}
