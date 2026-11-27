// Stops the demo stack that demo:up or the control panel started: every member, and the pm2
// daemon that runs them.
import { stopStack } from "./demo-stack";

if (await stopStack()) console.log("Stopped.");
else console.log("No demo stack is running; nothing to stop.");
