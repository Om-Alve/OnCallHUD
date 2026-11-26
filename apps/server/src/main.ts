import { buildPorts } from "./compose";
import { type Config, loadConfig } from "./config";
import type { Logger } from "./incident-service";
import type { Ports } from "./ports";
import { startServer } from "./server";
import { FileStateStore } from "./state";

const log: Logger = (message, error) =>
  error === undefined ? console.error(message) : console.error(message, error);

let config: Config;
let ports: Ports;
try {
  config = loadConfig(process.env);
  ports = buildPorts(config, log);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const server = await startServer(config, {
  ports,
  now: Date.now,
  state: new FileStateStore(config.stateFile, log),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  log,
});
console.log(`OnCall HUD server listening on ${server.url}`);
