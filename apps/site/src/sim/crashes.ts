import type { AlertFacts } from "@oncall-hud/protocol";
import { type DemoCrash, demoAlert } from "../../../server/src/demo-alerts";
import type { CrashOption } from "./contract";

/** What the page says about each crash the server's fake mode can stage; the rest comes from the
 * alert itself. */
const SHOWN: { id: DemoCrash; title: string; note?: string }[] = [
  { id: "checkout", title: "Empty cart at checkout" },
  { id: "inventory", title: "Negative quantity in inventory" },
  {
    id: "checkout-preview",
    title: "Second error in the same function",
    note: "Thrown in the same function of the same release, so it joins the open checkout incident.",
  },
];

export interface Crash {
  option: CrashOption;
  alert: AlertFacts;
}

export function demoCrashes(): Crash[] {
  return SHOWN.map(({ id, title, note }) => {
    const alert = demoAlert(id);
    return {
      alert,
      option: {
        id,
        service: alert.service,
        title,
        error: alert.title,
        request: alert.culprit,
        ...(note === undefined ? {} : { note }),
      },
    };
  });
}
