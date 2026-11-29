import { type BoardMessage, parseServerMessage, type ServerMessage } from "@oncall-hud/protocol";
import { render } from "../../../plugin/src/reduce";
import { initialState } from "../../../plugin/src/state";
import { DEFAULT_FAKE_TRANSCRIPT } from "../../../server/src/fakes";
import { ActivityLog } from "./activity";
import type { Container, Demo, DemoOptions, DemoSnapshot, Page, RingInput } from "./contract";
import { type Crash, demoCrashes } from "./crashes";
import { Glasses } from "./glasses";
import { SimServer } from "./server";
import { Timers } from "./timers";

/** The timings the demo runs at unless `createDemo` is told otherwise. */
export const DEMO_DEFAULTS = {
  stepMs: 1400,
  watch: { ms: 10_000, graceMs: 3_000 },
  maxAgents: 2,
} as const satisfies Required<DemoOptions>;

type Settings = Required<DemoOptions>;

/**
 * One run of the simulation: a server, the glasses and the socket between them. A reset throws
 * it away and makes a new one; nothing of it outlives `stop`.
 */
class World {
  readonly timers = new Timers();
  readonly activity: ActivityLog;
  readonly server: SimServer;
  readonly glasses: Glasses;
  online = true;
  private alive = true;

  constructor(
    settings: Settings,
    crashes: readonly Crash[],
    transcript: () => string,
    changed: () => void,
  ) {
    this.activity = new ActivityLog(changed);
    this.glasses = new Glasses(
      this.timers,
      {
        send: (message) => {
          // HudSocket.send drops a message while the socket is not open.
          if (!this.online) return;
          const frame = JSON.stringify(message);
          this.deliver(() => this.server.receive(frame, (reply) => this.toGlasses(reply)));
        },
        hydrate: () => {
          if (!this.online) return;
          const body = JSON.stringify(this.server.service.board());
          this.deliver(() => {
            const parsed = parseServerMessage(JSON.parse(body));
            if (parsed.ok) this.glasses.dispatch({ type: "hydrated", message: parsed.message });
          });
        },
      },
      changed,
    );
    this.server = new SimServer(
      { ...settings, transcript },
      crashes,
      this.activity,
      this.timers,
      (board: BoardMessage) => {
        this.toGlasses(board);
        changed();
      },
    );
    // A relaunch with a stored device token: the socket opens and the server sends the board.
    void this.server.ready.then(() => {
      if (this.alive && this.online) this.connect();
    });
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    if (online) this.connect();
    else this.glasses.dispatch({ type: "socket_closed" });
  }

  stop(): void {
    this.alive = false;
    this.server.stop();
    this.glasses.stop();
    this.timers.clearAll();
  }

  private connect(): void {
    this.glasses.dispatch({ type: "socket_opened" });
    this.toGlasses(this.server.service.board());
  }

  /** A server message on the socket: serialized, then parsed by the plugin's schema. */
  private toGlasses(message: ServerMessage): void {
    if (!this.online) return;
    const frame = JSON.stringify(message);
    this.deliver(() => {
      if (!this.online) return;
      const parsed = parseServerMessage(JSON.parse(frame));
      if (parsed.ok) this.glasses.dispatch({ type: "socket_message", message: parsed.message });
    });
  }

  /** Frames arrive after the code that sent them has finished, as over a socket. */
  private deliver(fn: () => void): void {
    void Promise.resolve().then(() => {
      if (this.alive) fn();
    });
  }
}

function sameContainer(a: Container, b: Container): boolean {
  if (
    a.kind !== b.kind ||
    a.id !== b.id ||
    a.name !== b.name ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.captures !== b.captures
  ) {
    return false;
  }
  if (a.kind === "text" && b.kind === "text") {
    return (
      a.content === b.content &&
      a.brightness === b.brightness &&
      JSON.stringify(a.frame) === JSON.stringify(b.frame)
    );
  }
  if (a.kind === "image" && b.kind === "image") {
    return a.pixels.length === b.pixels.length && a.pixels.every((v, i) => v === b.pixels[i]);
  }
  return false;
}

function samePage(a: Page, b: Page): boolean {
  return (
    a.screen === b.screen &&
    a.containers.length === b.containers.length &&
    a.containers.every((container, i) => {
      const other = b.containers[i];
      return other !== undefined && sameContainer(container, other);
    })
  );
}

function blankSnapshot(): DemoSnapshot {
  const page = render(initialState(Date.now()));
  return {
    page,
    screen: page.screen,
    connection: "connecting",
    incidents: [],
    activity: [],
    micOpen: false,
    canRegress: false,
  };
}

/**
 * The live demo. It starts on the first `subscribe` or the first action, so an instance nobody
 * uses (React StrictMode makes one) runs no timers. `dispose` stops it; using it again afterwards
 * starts it afresh.
 */
export function createDemo(options: DemoOptions = {}): Demo {
  const settings: Settings = {
    stepMs: options.stepMs ?? DEMO_DEFAULTS.stepMs,
    watch: options.watch ?? DEMO_DEFAULTS.watch,
    maxAgents: options.maxAgents ?? DEMO_DEFAULTS.maxAgents,
  };
  const crashes = demoCrashes();
  const listeners = new Set<() => void>();
  let transcript = DEFAULT_FAKE_TRANSCRIPT;
  let world: World | null = null;
  let snapshot = blankSnapshot();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const refresh = () => {
    if (world === null) return;
    const { glasses, server, activity } = world;
    const page = render(glasses.state);
    const next: DemoSnapshot = {
      page: samePage(page, snapshot.page) ? snapshot.page : page,
      screen: page.screen,
      connection: glasses.state.connection,
      incidents: server.incidents(),
      activity: activity.events as DemoSnapshot["activity"],
      micOpen: glasses.micOpen,
      canRegress: server.canRegress(),
    };
    const unchanged = (Object.keys(next) as (keyof DemoSnapshot)[]).every(
      (key) => next[key] === snapshot[key],
    );
    if (unchanged) return;
    snapshot = next;
    notify();
  };

  const start = (): World => {
    if (world === null) {
      // A stopped world changes nothing more, so its callbacks never reach the next one.
      world = new World(settings, crashes, () => transcript, refresh);
      refresh();
    }
    return world;
  };

  const stop = () => {
    world?.stop();
    world = null;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      start();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    crashes: crashes.map((crash) => crash.option),
    crash(id) {
      const crash = crashes.find((known) => known.option.id === id);
      if (crash === undefined) throw new Error(`No crash named ${id}`);
      start().server.crash(crash);
    },
    errorsAfterMerge() {
      start().server.errorsAfterMerge();
    },
    input(event: RingInput) {
      start().glasses.dispatch({ type: event });
    },
    setTranscript(text) {
      transcript = text;
    },
    defaultTranscript: DEFAULT_FAKE_TRANSCRIPT,
    setOnline(online) {
      start().setOnline(online);
    },
    reset() {
      stop();
      snapshot = blankSnapshot();
      start();
      notify();
    },
    dispose() {
      stop();
      snapshot = blankSnapshot();
      notify();
    },
  };
}
