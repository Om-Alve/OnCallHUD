// Stops the demo stack that demo:up or the control panel started, touching only the process ids
// recorded in .data/demo-up.json.
import { stackConfig, stopStack } from "./demo-stack";

if (await stopStack(stackConfig(), (line) => console.log(line))) console.log("Stopped.");
else console.log("No demo stack is recorded; nothing to stop.");
