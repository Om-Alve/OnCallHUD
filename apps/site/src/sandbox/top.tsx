// The top of the page on its own: the nav, the hero and how it works, with filler after them so
// the nav's scrolled state and the pinned lens can be seen.
import { Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { LensView, SAMPLE_NAMES, samplePages } from "../lens";
import { Hero } from "../sections/Hero";
import { HowItWorks } from "../sections/HowItWorks";
import { Nav } from "../sections/Nav";
import { Container } from "../ui/Container";
import "../styles.css";

function Filler({ id, title }: { id: string; title: string }) {
  return (
    <section id={id} className="border-t border-line py-24">
      <Container>
        <p className="font-mono text-[13px] text-ink-3">#{id}</p>
        <div className="mt-4 h-[70vh] text-2xl text-ink-3">{title}</div>
      </Container>
    </section>
  );
}

// The simulation is loaded on its own, so a half-built one does not blank this page.
const Provider: (props: { children: ReactNode }) => ReactNode = await import("../sim/react")
  .then((m) => m.DemoProvider)
  .catch((error: unknown) => {
    console.warn("sandbox: running without the DemoProvider", error);
    return Fragment;
  });

// ?gallery shows every sample page, to choose which ones tell the story.
const gallery = (
  <Container className="grid grid-cols-3 gap-6 py-10">
    {SAMPLE_NAMES.map((name) => (
      <figure key={name} className="bg-black">
        <LensView page={samplePages[name]} />
        <figcaption className="bg-ground pt-2 font-mono text-[13px] text-ink-3">{name}</figcaption>
      </figure>
    ))}
  </Container>
);

const page = (
  <Provider>
    <Nav />
    <main>
      <Hero />
      <Filler id="demo" title="The live demo" />
      <HowItWorks />
      <Filler id="films" title="The films" />
      <Filler id="safety" title="Safety" />
      <Filler id="run" title="Run it" />
    </main>
  </Provider>
);

createRoot(document.getElementById("root") as HTMLElement).render(
  location.search.includes("gallery") ? gallery : page,
);
