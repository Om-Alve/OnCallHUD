import { ArrowCounterClockwiseIcon, WarningIcon } from "@phosphor-icons/react";
import { useId } from "react";
import type { CrashOption, Demo, DemoSnapshot } from "../sim/contract";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";

/** The crashes on offer, compact, and the one thing you can break after a merge. */
export function BreakPanel({
  demo,
  snapshot,
  crash,
  regress,
}: {
  demo: Demo;
  snapshot: DemoSnapshot;
  crash: (option: CrashOption) => void;
  regress: () => void;
}) {
  const regressHelp = useId();
  const open = snapshot.incidents.filter((i) => i.open);

  return (
    <div className="flex flex-col gap-5 p-5">
      <div>
        <h3 className="text-sm font-medium text-ink">Break something</h3>
        <p className="mt-1 text-[13px] leading-snug text-ink-3">
          Each crash reaches Sentry, and the alert goes on to the glasses.
        </p>
        <ul className="mt-3 flex flex-col gap-2">
          {demo.crashes.map((option) => {
            const incident = open.find((i) => i.service === option.service);
            // A note matters when it changes what the crash does: here, joining an open incident.
            const note = incident ? option.note : undefined;
            return (
              <li key={option.id}>
                <button
                  type="button"
                  data-crash={option.id}
                  onClick={() => crash(option)}
                  title={`${option.request} · ${option.error}`}
                  className={cn(
                    "group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-control border px-3 py-2.5 text-left",
                    "border-line-strong bg-surface-2 transition-[border-color,background-color,transform] duration-200 ease-out-expo",
                    "hover:border-ink-3 hover:bg-[#1b241e] active:scale-[0.99]",
                  )}
                >
                  <span className="truncate text-sm font-medium text-ink">{option.title}</span>
                  <WarningIcon
                    size={15}
                    weight="bold"
                    aria-hidden
                    className="row-span-2 text-ink-3 transition-colors group-hover:text-lens"
                  />
                  <span className="truncate font-mono text-[13px] text-ink-3">
                    {option.service}
                    {incident ? (
                      <span className="ml-2 text-lens">{incident.incidentId} open</span>
                    ) : null}
                  </span>
                  {note ? (
                    <span className="col-span-2 mt-1 text-[13px] leading-snug text-ink-2">
                      {note}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
          {demo.crashes.length === 0 ? (
            <li className="rounded-control border border-dashed border-line-strong px-3.5 py-3 text-[13px] text-ink-3">
              The simulator is loading its services.
            </li>
          ) : null}
        </ul>
      </div>

      <div className="flex flex-col gap-2">
        <Button
          variant="secondary"
          className="min-h-11 w-full"
          disabled={!snapshot.canRegress}
          aria-describedby={regressHelp}
          onClick={regress}
        >
          <ArrowCounterClockwiseIcon size={16} weight="bold" aria-hidden />
          Make the errors come back
        </Button>
        <p id={regressHelp} className="text-[13px] leading-snug text-ink-3">
          {snapshot.canRegress
            ? "The merged fix is being watched, so its errors can keep coming."
            : "This opens up once a merged fix is being watched."}
        </p>
      </div>
    </div>
  );
}
