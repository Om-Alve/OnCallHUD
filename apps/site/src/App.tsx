import { DemoConsole } from "./demo/DemoConsole";
import { Films } from "./sections/Films";
import { Footer } from "./sections/Footer";
import { Hero } from "./sections/Hero";
import { HowItWorks } from "./sections/HowItWorks";
import { Nav } from "./sections/Nav";
import { Proof } from "./sections/Proof";
import { RunIt } from "./sections/RunIt";
import { Safety } from "./sections/Safety";
import { DemoProvider } from "./sim/react";

export function App() {
  return (
    <DemoProvider>
      <Nav />
      <main>
        <Hero />
        <DemoConsole />
        <HowItWorks />
        <Films />
        <Proof />
        <Safety />
        <RunIt />
      </main>
      <Footer />
    </DemoProvider>
  );
}
