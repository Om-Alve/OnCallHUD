import { type EvenHubEvent, OsEventTypeList } from "@evenrealities/even_hub_sdk";
import type { AppEvent } from "./state";

const BY_EVENT_TYPE: Partial<Record<OsEventTypeList, AppEvent>> = {
  [OsEventTypeList.CLICK_EVENT]: { type: "tap" },
  [OsEventTypeList.DOUBLE_CLICK_EVENT]: { type: "double_tap" },
  [OsEventTypeList.SCROLL_TOP_EVENT]: { type: "scroll_up" },
  [OsEventTypeList.SCROLL_BOTTOM_EVENT]: { type: "scroll_down" },
  [OsEventTypeList.LONG_PRESS_EVENT]: { type: "hold_start" },
  [OsEventTypeList.LONG_PRESS_RELEASE_EVENT]: { type: "hold_end" },
  [OsEventTypeList.FOREGROUND_ENTER_EVENT]: { type: "foreground_enter" },
  [OsEventTypeList.FOREGROUND_EXIT_EVENT]: { type: "foreground_exit" },
  [OsEventTypeList.ABNORMAL_EXIT_EVENT]: { type: "exit" },
  [OsEventTypeList.SYSTEM_EXIT_EVENT]: { type: "exit" },
};

/** Turns one onEvenHubEvent payload into the app's event vocabulary, or null if it is not one. */
export function toAppEvent(event: EvenHubEvent): AppEvent | null {
  const source = event.listEvent ?? event.textEvent ?? event.sysEvent;
  if (source === undefined) return null;
  // CLICK_EVENT is 0, the protobuf default, so hosts drop the field and a click arrives without one.
  const eventType = source.eventType ?? OsEventTypeList.CLICK_EVENT;
  return BY_EVENT_TYPE[eventType] ?? null;
}
