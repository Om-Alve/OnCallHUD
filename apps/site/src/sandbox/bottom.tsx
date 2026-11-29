// The lower half of the page on its own: films, proof, safety, run it and the footer.
import { createRoot } from "react-dom/client";
import { Films } from "../sections/Films";
import { Footer } from "../sections/Footer";
import { Proof } from "../sections/Proof";
import { RunIt } from "../sections/RunIt";
import { Safety } from "../sections/Safety";
import "../styles.css";

createRoot(document.getElementById("root") as HTMLElement).render(
  <>
    <main>
      <Films />
      <Proof />
      <Safety />
      <RunIt />
    </main>
    <Footer />
  </>,
);
