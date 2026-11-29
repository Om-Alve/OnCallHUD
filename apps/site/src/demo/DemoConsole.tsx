import { useDemo } from "../sim/react";
import { DemoSection } from "./Console";

/** The live demo: the simulator on the page, as an instrument the visitor plays. */
export function DemoConsole() {
  return <DemoSection demo={useDemo()} />;
}
