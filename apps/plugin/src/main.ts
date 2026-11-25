import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { parseServerMessage } from "@oncall-hud/protocol";
import { parseConfig } from "./config";
import { GlassDriver } from "./glass";
import { toAppEvent } from "./input";
import { textContents } from "./page";
import { nextTickIn, reduce, render } from "./reduce";
import { HudSocket } from "./socket";
import { type AppEvent, type Effect, initialState } from "./state";

async function main(): Promise<void> {
  const config = parseConfig(import.meta.env.VITE_SERVER_URL);
  const bridge = await waitForEvenAppBridge();

  const glass = new GlassDriver(bridge, {
    onApplied: (page, via) => {
      if (import.meta.env.DEV) {
        console.log(
          `[page] ${JSON.stringify({ screen: page.screen, via, texts: textContents(page) })}`,
        );
      }
    },
    onError: (message) => console.warn(`[glass] ${message}`),
  });

  let state = initialState(Date.now());
  let tickTimer: ReturnType<typeof setTimeout> | null = null;

  // One timer, rescheduled after every event for exactly as long as the state allows.
  const scheduleTick = (): void => {
    if (tickTimer !== null) clearTimeout(tickTimer);
    tickTimer = setTimeout(() => dispatch({ type: "tick" }), nextTickIn(state));
  };

  const dispatch = (event: AppEvent): void => {
    const step = reduce(state, event, Date.now());
    state = step.state;
    glass.submit(render(state));
    for (const effect of step.effects) run(effect);
    scheduleTick();
  };

  const socket = new HudSocket({
    url: config.socketUrl,
    onEvent: dispatch,
    onWarning: (message) => console.warn(`[socket] ${message}`),
  });

  const hydrate = async (): Promise<void> => {
    try {
      const response = await fetch(`${config.httpBase}/api/incidents/active`);
      const parsed = parseServerMessage(await response.json());
      if (parsed.ok) dispatch({ type: "hydrated", message: parsed.message });
      else console.warn(`[hydrate] unexpected body: ${parsed.error}`);
    } catch (error) {
      console.warn(`[hydrate] failed: ${String(error)}`);
    }
  };

  function run(effect: Effect): void {
    if (import.meta.env.DEV) console.log(`[effect] ${JSON.stringify(effect)}`);
    switch (effect.type) {
      case "send":
        socket.send(effect.message);
        break;
      case "exit":
        void bridge.shutDownPageContainer(1);
        break;
      case "hydrate":
        void hydrate();
        break;
      case "disconnect":
        socket.close();
        break;
    }
  }

  bridge.onEvenHubEvent((payload) => {
    const event = toAppEvent(payload);
    if (event !== null) dispatch(event);
  });

  glass.submit(render(state));
  scheduleTick();
  socket.start();
}

void main();
