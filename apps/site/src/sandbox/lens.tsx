// The lens renderer on its own: every sample page beside the simulator's screenshot of the same
// screen, then at three sizes with the glow, then composited over a photo-like ground.
// http://127.0.0.1:5312/sandbox/lens.html. `scripts/lens-check.mjs` measures it against the
// references through `window.lensCheck`.
import { createRoot } from "react-dom/client";
import {
  drawPage,
  LENS_HEIGHT,
  LENS_WIDTH,
  LensView,
  SAMPLE_NAMES,
  type SampleName,
  samplePages,
} from "../lens";
import "../styles.css";

// The simulator's screenshots: committed ones in docs/ and the store listing, and the scenario
// runs' artifacts when they are on this machine (they are git-ignored).
const shots = {
  ...import.meta.glob<string>("../../../../artifacts/sim/*.png", {
    query: "?url",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob<string>("../../../../docs/images/lens-*.png", {
    query: "?url",
    import: "default",
    eager: true,
  }),
};

const REFERENCES: Partial<Record<SampleName, string>> = {
  standby: "artifacts/sim/screens-0-standby.png",
  inbox: "artifacts/sim/screens-9-inbox-two.png",
  diagnosing: "artifacts/sim/screens-1-diagnosing.png",
  cockpit: "docs/images/lens-cockpit.png",
  voice: "artifacts/sim/screens-16-voice-recording.png",
  voiceReview: "artifacts/sim/screens-16-voice-review.png",
  prDetail: "artifacts/sim/screens-17-pr-detail.png",
  accept: "artifacts/sim/screens-5-accept-holding.png",
  undo: "artifacts/sim/screens-6-undo-3.png",
  merging: "artifacts/sim/screens-18-merging.png",
  watching: "artifacts/sim/screens-11-watching.png",
  regressed: "artifacts/sim/screens-11-regressed.png",
  resolved: "artifacts/sim/screens-12-resolved.png",
  dark: "artifacts/sim/standby-dark.png",
};

/** References made from exactly the sample's data and clock, which must match pixel for pixel. The
 * others come from scenario runs with other incidents on the board, other proposals or times. */
const EXACT: ReadonlySet<SampleName> = new Set(["standby", "diagnosing", "cockpit", "dark"]);

function referenceUrl(name: SampleName): string | undefined {
  const path = REFERENCES[name];
  return path === undefined ? undefined : shots[`../../../../${path}`];
}

declare global {
  interface Window {
    lensCheck: {
      names: SampleName[];
      reference(name: SampleName): string | undefined;
      /** Whether the reference shows exactly the sample's data. */
      exact(name: SampleName): boolean;
      /** The sample drawn with no glow on a 576 x 288 canvas, as RGBA. */
      render(name: SampleName): number[];
      /** The sample's text lines: each container's box split into its 27 px lines. */
      lines(name: SampleName): { label: string; x: number; y: number; w: number; h: number }[];
    };
  }
}

window.lensCheck = {
  names: SAMPLE_NAMES,
  reference: referenceUrl,
  exact: (name) => EXACT.has(name),
  render(name) {
    const canvas = document.createElement("canvas");
    canvas.width = LENS_WIDTH;
    canvas.height = LENS_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return [];
    drawPage(ctx, samplePages[name], { glow: false });
    return Array.from(ctx.getImageData(0, 0, LENS_WIDTH, LENS_HEIGHT).data);
  },
  lines(name) {
    return samplePages[name].containers.flatMap((c) => {
      if (c.kind !== "text" || c.content.trim() === "") return [];
      return c.content.split("\n").map((line, i) => ({
        label: `${c.name}: ${line.trim()}`,
        x: c.x,
        y: c.y + i * 27,
        w: c.width,
        h: Math.min(27, c.height - i * 27),
      }));
    });
  },
};

function Caption({ children }: { children: string }) {
  return <p className="mb-2 font-mono text-[13px] text-ink-3">{children}</p>;
}

function Sandbox() {
  return (
    <div className="space-y-16 px-8 py-12">
      <section>
        <h1 className="text-3xl font-semibold tracking-tight">Lens renderer</h1>
        <p className="mt-2 max-w-[70ch] text-ink-2">
          Left: LensView with no glow at 576 px. Right: the simulator's screenshot of the same
          screen, on black. Some references come from scenario runs with other data or times.
        </p>
      </section>

      <section className="space-y-8">
        {SAMPLE_NAMES.map((name) => {
          const ref = referenceUrl(name);
          return (
            <div key={name} className="flex flex-wrap gap-6">
              <div style={{ width: LENS_WIDTH }}>
                <Caption>{`${name} · LensView`}</Caption>
                <div className="bg-black" data-sample={name}>
                  <LensView page={samplePages[name]} glow={false} />
                </div>
              </div>
              <div style={{ width: LENS_WIDTH }}>
                <Caption>
                  {ref === undefined
                    ? "no reference"
                    : `${REFERENCES[name] ?? ""}${EXACT.has(name) ? " · same data" : " · other data"}`}
                </Caption>
                <div className="bg-black" style={{ height: LENS_HEIGHT }}>
                  {ref !== undefined && (
                    <img src={ref} alt="" width={LENS_WIDTH} height={LENS_HEIGHT} />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      <section className="space-y-8">
        <h2 className="text-xl font-semibold">With glow at 300, 576 and 1000 px</h2>
        {(["cockpit", "accept", "prDetail"] as const).map((name) => (
          <div key={name} className="flex flex-wrap items-start gap-6">
            {[300, 576, 1000].map((width) => (
              <div key={width} style={{ width }}>
                <Caption>{`${name} · ${width} px`}</Caption>
                <div className="bg-black">
                  <LensView page={samplePages[name]} />
                </div>
              </div>
            ))}
          </div>
        ))}
        <div className="flex flex-wrap items-start gap-6">
          {[120, 160, 200].map((width) => (
            <div key={width} style={{ width }}>
              <Caption>{`${width} px`}</Caption>
              <div className="bg-black">
                <LensView page={samplePages.cockpit} />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-4 text-xl font-semibold">
          Over a photo-like ground, mix-blend-mode screen
        </h2>
        <div
          className="relative overflow-hidden rounded-panel"
          style={{
            width: 900,
            height: 520,
            background:
              "radial-gradient(120% 90% at 20% 15%, #d9c7a8 0%, #8a7a66 35%, #3b3631 70%, #141210 100%), linear-gradient(160deg, #6f8796, #2a2622)",
          }}
        >
          <div
            className="absolute"
            style={{ left: 150, top: 110, width: 600, mixBlendMode: "screen" }}
          >
            <LensView page={samplePages.cockpit} />
          </div>
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Sandbox />);
