import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { buttonClass } from "../../ui/Button";

interface TerminalProps {
  /** Shell lines, each with an optional trailing `# comment`. */
  lines: readonly string[];
  label: string;
}

type CopyState = "idle" | "copied" | "failed";

function splitComment(line: string): { command: string; pad: string; comment: string } {
  const match = /^(.*?)(\s+)(#.*)$/.exec(line);
  if (!match) return { command: line, pad: "", comment: "" };
  const [, command = line, pad = "", comment = ""] = match;
  return { command, pad, comment };
}

/** Copies through a hidden textarea, for when the clipboard API is missing or refused. */
function copyWithSelection(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** A terminal panel with a copy button that copies the commands without their comments. */
export function Terminal({ lines, label }: TerminalProps) {
  const parsed = lines.map(splitComment);
  const commands = parsed.map((l) => l.command).join("\n");
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(commands);
      ok = true;
    } catch {
      ok = copyWithSelection(commands);
    }
    setState(ok ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), ok ? 2000 : 4000);
  }

  return (
    <div className="overflow-hidden rounded-panel border border-line bg-surface">
      <div className="flex items-center justify-between gap-4 border-b border-line py-2 pr-2 pl-5">
        <p className="text-[13px] text-ink-3">{label}</p>
        <button
          type="button"
          onClick={copy}
          className={buttonClass("quiet", "md", "h-9 px-3 text-[13px]")}
        >
          {state === "copied" ? (
            <CheckIcon aria-hidden weight="bold" className="size-4 text-lens" />
          ) : (
            <CopyIcon aria-hidden weight="bold" className="size-4" />
          )}
          <span className="min-w-[5.5ch] text-left">{state === "copied" ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {/* Long lines scroll sideways rather than break mid-token. */}
      <pre className="m-0 overflow-x-auto py-5 font-mono text-[13px] leading-[1.9] text-ink focus-visible:outline-offset-[-2px] md:py-6 md:text-sm">
        <code className="inline-block min-w-full px-5 md:px-6">
          {parsed.map((l, i) => (
            <span key={lines[i]} className="block whitespace-pre">
              <span aria-hidden className="select-none text-ink-3">
                ${" "}
              </span>
              {l.command}
              {l.comment ? (
                <span className="text-ink-3">
                  {l.pad}
                  {l.comment}
                </span>
              ) : null}
            </span>
          ))}
        </code>
      </pre>
      <div aria-live="polite">
        {state === "copied" ? <span className="sr-only">Commands copied</span> : null}
        {state === "failed" ? (
          <p className="border-t border-line px-5 py-3 text-[13px] text-ink-2">
            Your browser blocked the clipboard, so select the lines above to copy them.
          </p>
        ) : null}
      </div>
    </div>
  );
}
