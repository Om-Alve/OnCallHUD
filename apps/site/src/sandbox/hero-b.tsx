// Variant B of the hero on its own, under the real nav, with filler after it so the nav's
// scrolled state can be seen: http://127.0.0.1:<port>/sandbox/hero-b.html
import { createRoot } from "react-dom/client";
import { HeroB } from "../sections/hero/HeroB";
import { Nav } from "../sections/Nav";
import { DemoProvider } from "../sim/react";
import { Container } from "../ui/Container";
import "../styles.css";

function Filler({ id, title }: { id: string; title: string }) {
  return (
    <section id={id} className="border-t border-line py-24">
      <Container>
        <div className="h-[70vh] text-2xl text-ink-3">{title}</div>
      </Container>
    </section>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <DemoProvider>
    <Nav />
    <main>
      <HeroB />
      <Filler id="demo" title="The live demo" />
      <Filler id="films" title="The films" />
    </main>
  </DemoProvider>,
);
