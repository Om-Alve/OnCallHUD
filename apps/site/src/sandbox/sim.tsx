// The simulation on its own, with a plain button for every Demo method and a dump of the lens text
// and the activity feed: http://127.0.0.1:<port>/sandbox/sim.html. scripts/sim-check.mjs drives
// it in a real browser. Timings can be shortened with ?stepMs=400&watchMs=5000&graceMs=1500.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DemoOptions, RingInput } from "../sim/contract";
import { DemoProvider, useDemo, useDemoSnapshot } from "../sim/react";
import "../styles.css";

function optionsFromUrl(): DemoOptions {
  const params = new URLSearchParams(window.location.search);
  const number = (name: string) => {
    const value = params.get(name);
    return value === null ? undefined : Number(value);
  };
  const stepMs = number("stepMs");
  const watchMs = number("watchMs");
  const graceMs = number("graceMs");
  const maxAgents = number("maxAgents");
  return {
    ...(stepMs === undefined ? {} : { stepMs }),
    ...(watchMs === undefined ? {} : { watch: { ms: watchMs, graceMs: graceMs ?? 1000 } }),
    ...(maxAgents === undefined ? {} : { maxAgents }),
  };
}

const RING: { input: RingInput; label: string }[] = [
  { input: "tap", label: "tap" },
  { input: "double_tap", label: "double tap" },
  { input: "scroll_up", label: "scroll up" },
  { input: "scroll_down", label: "scroll down" },
];

const button =
  "rounded-control border border-line-strong bg-surface-2 px-3 py-1.5 font-mono text-sm text-ink hover:border-lens active:bg-surface";

function Controls() {
  const demo = useDemo();
  const snapshot = useDemoSnapshot();
  const [transcript, setTranscript] = useState(demo.defaultTranscript);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {demo.crashes.map((crash) => (
          <button
            key={crash.id}
            type="button"
            className={button}
            data-crash={crash.id}
            title={crash.note}
            onClick={() => demo.crash(crash.id)}
          >
            crash: {crash.title}
          </button>
        ))}
        <button
          type="button"
          className={button}
          disabled={!snapshot.canRegress}
          onClick={() => demo.errorsAfterMerge()}
        >
          errors after merge
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {RING.map(({ input, label }) => (
          <button key={input} type="button" className={button} onClick={() => demo.input(input)}>
            {label}
          </button>
        ))}
        <button
          type="button"
          className={button}
          onPointerDown={() => demo.input("hold_start")}
          onPointerUp={() => demo.input("hold_end")}
        >
          hold
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="w-96 rounded-control border border-line-strong bg-surface px-3 py-1.5 font-mono text-sm"
          value={transcript}
          aria-label="transcript"
          onChange={(event) => setTranscript(event.target.value)}
        />
        <button type="button" className={button} onClick={() => demo.setTranscript(transcript)}>
          set transcript
        </button>
        <button type="button" className={button} onClick={() => demo.setOnline(false)}>
          go offline
        </button>
        <button type="button" className={button} onClick={() => demo.setOnline(true)}>
          go online
        </button>
        <button type="button" className={button} onClick={() => demo.reset()}>
          reset
        </button>
        <button type="button" className={button} onClick={() => demo.dispose()}>
          dispose
        </button>
      </div>
    </div>
  );
}

function Dump() {
  const snapshot = useDemoSnapshot();
  const texts = snapshot.page.containers.flatMap((c) =>
    c.kind === "text" ? [`${c.name}: ${c.content}`] : [`${c.name}: <image ${c.width}x${c.height}>`],
  );
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div>
        <p className="font-mono text-sm text-ink-3">
          screen <span data-testid="screen">{snapshot.screen}</span> · connection{" "}
          <span data-testid="connection">{snapshot.connection}</span> · mic{" "}
          {snapshot.micOpen ? "open" : "closed"} · canRegress {String(snapshot.canRegress)}
        </p>
        <pre
          data-testid="lens"
          className="mt-2 overflow-x-auto whitespace-pre rounded-panel bg-surface p-4 font-mono text-xs text-lens"
        >
          {texts.join("\n")}
        </pre>
        <pre data-testid="incidents" className="mt-2 font-mono text-xs text-ink-2">
          {snapshot.incidents
            .map((i) => `${i.incidentId} ${i.service} ${i.phase} ${i.open ? "open" : "closed"}`)
            .join("\n")}
        </pre>
      </div>
      <ol data-testid="activity" className="flex flex-col gap-1 font-mono text-xs text-ink-2">
        {snapshot.activity.map((event) => (
          <li key={event.id}>
            <span className="text-ink-3">
              {event.source} {event.incidentId ?? ""}
            </span>{" "}
            {event.title}
            {event.detail === undefined ? null : (
              <pre className="whitespace-pre-wrap pl-4 text-ink-3">{event.detail}</pre>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <DemoProvider options={optionsFromUrl()}>
      <main className="flex flex-col gap-6 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">Simulation sandbox</h1>
        <Controls />
        <Dump />
      </main>
    </DemoProvider>
  </StrictMode>,
);
