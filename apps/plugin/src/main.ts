import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { parseServerMessage } from "@oncall-hud/protocol";
import { parseConfig } from "./config";
import { GlassDriver } from "./glass";
import { toAppEvent } from "./input";
import { textContents } from "./page";
import { reduce, render } from "./reduce";
import { HudSocket } from "./socket";
import { type AppEvent, type Effect, initialState } from "./state";

const TICK_MS = 1000;

async function main(): Promise<void> {
  const config = parseConfig(import.meta.env.VITE_SERVER_URL);
  const bridge = await waitForEvenAppBridge();

  const glass = new GlassDriver(bridge, {
    onApplied: (page) => {
      if (import.meta.env.DEV) {
        console.log(`[page] ${JSON.stringify({ screen: page.screen, texts: textContents(page) })}`);
      }
    },
    onError: (message) => console.warn(`[glass] ${message}`),
  });

  let state = initialState(Date.now());

  const dispatch = (event: AppEvent): void => {
    const step = reduce(state, event);
    state = step.state;
    glass.submit(render(state));
    for (const effect of step.effects) run(effect);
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
  socket.start();
  setInterval(() => dispatch({ type: "tick", now: Date.now() }), TICK_MS);
}

void main();
