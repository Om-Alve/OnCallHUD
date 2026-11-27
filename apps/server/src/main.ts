import { type BuiltPorts, buildPorts } from "./compose";
import { type Config, loadConfig } from "./config";
import { DeviceRegistry, FileDeviceStore } from "./devices";
import type { Logger } from "./incident-service";
import { startServer } from "./server";
import { FileStateStore } from "./state";

const log: Logger = (message, error) =>
  error === undefined ? console.error(message) : console.error(message, error);

let config: Config;
let ports: BuiltPorts;
let devices: DeviceRegistry;
try {
  config = loadConfig(process.env);
  devices = new DeviceRegistry(new FileDeviceStore(config.devicesFile), Date.now);
  ports = buildPorts(config, log);
  await ports.ready();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const server = await startServer(config, {
  ports,
  devices,
  now: Date.now,
  state: new FileStateStore(config.stateFile, log),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  log,
});
console.log(`OnCall HUD server listening on ${server.url}`);
// Under the demo stack's pm2, which waits for this before it starts the tunnel.
process.send?.("ready");
const stopAlertSource = ports.alertSource.start((alert) => server.service.receiveAlert(alert));

let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`${signal}: stopping`);
  stopAlertSource();
  await server.close();
  await ports.workshop
    .releaseAll()
    .catch((error) => log("Removing workshop checkouts failed", error));
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(signal));
}
