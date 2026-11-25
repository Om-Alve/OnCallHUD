import { loadConfig } from "./config";
import { createFakePorts } from "./fakes";
import { startServer } from "./server";

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const server = await startServer(config, {
  ports: createFakePorts({ stepMs: config.fakeAgentStepMs }),
  now: Date.now,
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  log: (message, error) => console.error(message, error ?? ""),
});
console.log(`OnCall HUD server listening on ${server.url} (fake adapters)`);
