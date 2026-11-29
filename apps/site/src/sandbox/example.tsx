// A sandbox page mounts one piece on its own, so it can be looked at while the rest of the page
// is still being built: http://127.0.0.1:<port>/sandbox/example.html. Sandboxes are not built.
import { createRoot } from "react-dom/client";
import { Button } from "../ui/Button";
import { Container } from "../ui/Container";
import "../styles.css";

createRoot(document.getElementById("root") as HTMLElement).render(
  <Container className="py-16">
    <h1 className="text-4xl font-semibold tracking-tight">Sandbox</h1>
    <p className="mt-3 max-w-[60ch] text-ink-2">Mount your own component here.</p>
    <div className="mt-6 flex gap-3">
      <Button>Primary</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="quiet">Quiet</Button>
    </div>
  </Container>,
);
