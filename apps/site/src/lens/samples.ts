// Real pages for each moment of an incident: the plugin's own reducer and screens, driven by the
// events the glasses and the server would send, with the repository's test fixtures as the data.
// The clock is fixed at 17:56 on the day of the demo, the time on the README's lens screenshots.
import type { BoardMessage, ServerMessage } from "@oncall-hud/protocol";
import { reduce, render } from "../../../plugin/src/reduce";
import { type AppEvent, type AppState, initialState } from "../../../plugin/src/state";
import { at, FIX_WITH_DETAIL, fixtures, othersOf } from "../../../plugin/src/test-fixtures";
import type { Page } from "../sim/contract";

export type SampleName =
  | "standby"
  | "inbox"
  | "diagnosing"
  | "cockpit"
  | "voice"
  | "voiceReview"
  | "prDetail"
  | "accept"
  | "undo"
  | "merging"
  | "watching"
  | "regressed"
  | "resolved"
  | "dark";

/** The lens clock on every sample. */
export const SAMPLE_NOW = at(17, 56);
/** The incident opened twelve minutes before, as in the simulator scenarios. */
const OPENED = SAMPLE_NOW - 12 * 60_000;

const f = fixtures(OPENED);
const { stages, incident, closed } = f;
const others = othersOf(f);
const board = (
  incidents: Parameters<typeof f.board>[0],
  recent: ReturnType<typeof closed>[] = [],
) => f.board(incidents, { serverTime: SAMPLE_NOW, recent });

/** Plays `events` into the plugin's reducer; each is [event, milliseconds after SAMPLE_NOW]. */
function play(start: AppState, events: [AppEvent, number][]): AppState {
  return events.reduce((state, [event, at]) => reduce(state, event, SAMPLE_NOW + at).state, start);
}

/** The plugin just connected and received `first`, at SAMPLE_NOW. */
function live(first: BoardMessage): AppState {
  return play(initialState(SAMPLE_NOW - 2000), [
    [{ type: "socket_opened" }, -1500],
    [{ type: "socket_message", message: first }, 0],
  ]);
}

const message = (m: ServerMessage): AppEvent => ({ type: "socket_message", message: m });

const allClear = board([], [closed(stages.resolved, "INC-203")]);
const ready = incident(stages.ready);
const readyWithDiff = incident({
  ...stages.ready,
  fix: { status: "tested", proposal: FIX_WITH_DETAIL },
});
const cockpit = live(board([ready]));

/** Ring held on the cockpit: voice records, the server answers with what it heard. */
const recording = play(cockpit, [
  [{ type: "hold_start" }, 1000],
  [{ type: "tick" }, 1500],
  [{ type: "audio_level", level: 0.62 }, 1900],
  [{ type: "tick" }, 1900],
]);
const released = play(recording, [[{ type: "hold_end" }, 2600]]);
const take = (() => {
  const nav = released.lens.focus?.phase === "ready" ? released.lens.focus.nav : null;
  return nav?.open === "voice" && nav.voice.kind === "transcribing" ? nav.voice.take : 0;
})();
const reviewing = play(released, [
  [
    message({
      type: "TRANSCRIPT",
      incidentId: ready.incidentId,
      take,
      transcript: "Also log a warning before returning 400",
    }),
    3400,
  ],
]);

/** A tap opens the confirm; the hold is 1.2 s into its 2 s. */
const accepting = play(cockpit, [
  [{ type: "tap" }, 1000],
  [{ type: "hold_start" }, 2000],
  [{ type: "tick" }, 3200],
]);

/** On the confirm, a double tap opens the pull request's diff. */
const prDetail = play(live(board([readyWithDiff])), [
  [{ type: "tap" }, 1000],
  [{ type: "double_tap" }, 2000],
]);

const watchingIncident = incident({ ...stages.watching, watchUntil: SAMPLE_NOW + 192_000 });

const states: Record<SampleName, AppState> = {
  // Reaching an all-clear standby shows its one dim line for a few seconds.
  standby: live(allClear),
  inbox: live(board([ready, others.search])),
  diagnosing: live(board([incident(stages.diagnosing)])),
  cockpit,
  voice: recording,
  voiceReview: reviewing,
  prDetail,
  accept: accepting,
  undo: live(
    board([
      incident({
        phase: "undo_window",
        accepted: { kind: "fix", before: stages.ready },
        undoDeadline: SAMPLE_NOW + 3000,
      }),
    ]),
  ),
  merging: live(board([incident(stages.merging)])),
  watching: live(board([watchingIncident])),
  regressed: live(board([incident(stages.regressed)])),
  // The watch ends: the board drops the incident into `recent`, and its card stays as resolved.
  resolved: play(live(board([watchingIncident])), [
    [message(board([], [closed(stages.resolved)])), 1000],
  ]),
  // Then standby, and after its line has shown, nothing at all.
  dark: play(live(allClear), [[{ type: "tick" }, 6000]]),
};

/** One page per moment of an incident, drawn by the plugin's own screens from sample data. */
export const samplePages: Record<SampleName, Page> = Object.fromEntries(
  Object.entries(states).map(([name, state]) => [name, render(state)]),
) as Record<SampleName, Page>;

/** The samples in the order an incident goes through them. */
export const SAMPLE_NAMES = Object.keys(states) as SampleName[];
