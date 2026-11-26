import { fileURLToPath } from "node:url";

/** Written by demo:up while its stack runs, read by demo:down. */
export const DEMO_UP_PID_FILE =
  process.env.DEMO_UP_PID_FILE ??
  fileURLToPath(new URL("../../../.data/demo-up.json", import.meta.url));

export interface StackFile {
  /** The demo:up process, which stops its members when it gets SIGTERM. */
  supervisor: number;
  /** Process group leaders, one per member. */
  members: { name: string; pid: number }[];
}
