import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { Demo, DemoOptions, DemoSnapshot } from "./contract";
import { createDemo } from "./index";

const DemoContext = createContext<Demo | null>(null);

/**
 * One simulation for the whole page, so the hero and the console show the same glasses. It
 * starts when the first component subscribes; `options` are read once, on the first render.
 * Under StrictMode the dispose of the simulated unmount stops it, and the resubscribe starts it
 * again from a clean standby.
 */
export function DemoProvider({
  children,
  options,
}: {
  children: ReactNode;
  options?: DemoOptions;
}) {
  const [demo] = useState(() => createDemo(options));
  useEffect(() => () => demo.dispose(), [demo]);
  return <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>;
}

export function useDemo(): Demo {
  const demo = useContext(DemoContext);
  if (demo === null) throw new Error("useDemo needs a DemoProvider above it");
  return demo;
}

export function useDemoSnapshot(): DemoSnapshot {
  const demo = useDemo();
  return useSyncExternalStore(demo.subscribe, demo.getSnapshot);
}
