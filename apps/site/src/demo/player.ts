// "Play it for me": one whole incident, played through the public API the way a visitor would,
// moving on when the lens shows the next screen rather than after fixed sleeps.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Demo, DemoSnapshot } from "../sim/contract";
import { lensHint } from "./coach";
import type { Ring } from "./ring";

/** What "Play it for me" is doing, to follow "Playing it for you, now …". */
export const PLAY_STEPS = [
  "crashing the service",
  "waiting for Claude's fix",
  "holding the ring to say a change",
  "sending the change and waiting for the tests",
  "tapping to open the fix",
  "holding the ring for 2 seconds to merge",
  "waiting for the merge and the watch",
] as const;

export type PlayState =
  | { kind: "idle" }
  | { kind: "playing"; step: number }
  | { kind: "done" }
  | { kind: "stopped"; step: number; reason: string };

class Stopped extends Error {}

/** Resolves once `ready` holds for the snapshot, or rejects when stopped or after `timeoutMs`. */
function until(
  demo: Demo,
  signal: AbortSignal,
  ready: (s: DemoSnapshot) => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped("stopped"));
    if (ready(demo.getSnapshot())) return resolve();
    const done = (fn: () => void) => {
      unsubscribe();
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      fn();
    };
    const abort = () => done(() => reject(new Stopped("stopped")));
    const unsubscribe = demo.subscribe(() => {
      if (ready(demo.getSnapshot())) done(resolve);
    });
    const timer = setTimeout(() => done(() => reject(new Error(what))), timeoutMs);
    signal.addEventListener("abort", abort);
  });
}

/** A beat for the eye between two inputs, so the visitor can read what the lens shows. */
function beat(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped("stopped"));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new Stopped("stopped"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

const on = (screen: string) => (s: DemoSnapshot) => s.screen === screen;
const fixReady = (s: DemoSnapshot) =>
  s.screen === "cockpit" && lensHint(s.page).startsWith("HOLD speak");

async function script(
  demo: Demo,
  ring: Ring,
  transcript: string,
  signal: AbortSignal,
  step: (n: number) => void,
) {
  const first = demo.crashes[0];
  if (first === undefined) throw new Error("There is no service to crash.");
  const snap = demo.getSnapshot();
  if (snap.connection === "offline") demo.setOnline(true);
  if (snap.incidents.length > 0 || snap.screen !== "standby") demo.reset();
  await until(demo, signal, (s) => s.screen === "standby", 5000, "The lens did not reach standby.");

  step(0);
  demo.setTranscript(transcript);
  demo.crash(first.id);
  await until(demo, signal, (s) => s.screen !== "standby", 15000, "No alert reached the lens.");

  step(1);
  await until(demo, signal, fixReady, 60000, "Claude's fix did not reach the lens.");
  await beat(signal, 1600);

  step(2);
  ring.holdStart("player");
  await until(demo, signal, (s) => s.micOpen, 3000, "The microphone did not open.");
  await beat(signal, 1800);
  ring.holdEnd("player");
  await until(
    demo,
    signal,
    (s) => s.screen === "voice" && lensHint(s.page).startsWith("TAP send"),
    15000,
    "The transcript did not come back.",
  );
  await beat(signal, 1600);

  step(3);
  ring.press("tap", "player");
  await until(
    demo,
    signal,
    (s) => s.screen === "cockpit",
    15000,
    "Claude did not take the change.",
  );
  await until(demo, signal, fixReady, 60000, "The revised fix did not pass its tests.");
  await beat(signal, 1600);

  step(4);
  ring.press("tap", "player");
  await until(demo, signal, on("accept_confirm"), 5000, "The confirm did not open.");
  await beat(signal, 1200);

  step(5);
  ring.holdStart("player");
  await beat(signal, 2300);
  ring.holdEnd("player");
  await until(demo, signal, on("undo"), 10000, "The server did not accept the merge.");

  step(6);
  await until(demo, signal, on("resolved"), 180000, "The incident did not resolve.");
}

/** Runs the script; any input from the visitor stops it. */
export function usePlayer(demo: Demo, ringRef: { current: Ring | null }) {
  const [state, setState] = useState<PlayState>({ kind: "idle" });
  const controller = useRef<AbortController | null>(null);
  const stepRef = useRef(0);

  const stop = useCallback(
    (reason: string) => {
      const c = controller.current;
      if (c === null) return;
      controller.current = null;
      c.abort();
      ringRef.current?.holdEnd("player");
      setState({ kind: "stopped", step: stepRef.current, reason });
    },
    [ringRef],
  );

  const play = useCallback(
    (transcript: string) => {
      const ring = ringRef.current;
      if (ring === null || controller.current !== null) return;
      const c = new AbortController();
      controller.current = c;
      stepRef.current = 0;
      setState({ kind: "playing", step: 0 });
      script(demo, ring, transcript, c.signal, (n) => {
        stepRef.current = n;
        setState({ kind: "playing", step: n });
      }).then(
        () => {
          if (controller.current !== c) return;
          controller.current = null;
          setState({ kind: "done" });
        },
        (error: unknown) => {
          if (controller.current !== c) return;
          controller.current = null;
          ringRef.current?.holdEnd("player");
          const reason = error instanceof Error ? error.message : "It stopped.";
          setState({ kind: "stopped", step: stepRef.current, reason });
        },
      );
    },
    [demo, ringRef],
  );

  const clear = useCallback(() => setState({ kind: "idle" }), []);

  useEffect(() => () => controller.current?.abort(), []);

  return { state, play, stop, clear, playing: state.kind === "playing" };
}
