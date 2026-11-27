# Measured numbers

This page lists the timings measured in live and simulator runs, and the runs each number comes from. For an overview of the project, see the [README](../README.md).

## The run series

The live numbers come from runs against real Sentry, Claude, GitHub, Slack, Notion and Deepgram.

The board series of 2026-11-27 is the only one measured on the board. Every older series was measured on the single-incident server the board replaced. That server handled one incident at a time, offered a fix with no revert beside it, and resolved at the merge with no watch. Its rows are kept as they were.

Each row of the table names the runs it came from.

### Board series

Ten live runs on 2026-11-27: INC-204 to INC-217, PRs #53 to #77.

How each run started:

- after `pnpm demo:reset` on a fresh `pnpm demo:up`;
- on the board server, with the Sentry poller on and one Slack channel.

Six `pnpm sim:live` runs:

- The first stopped on a fault in the script, since fixed. It is not in the table.
- One accepted the fix after a voice tweak, with the default 5-minute watch.
- One accepted the revert (`--accept-revert --skip-voice`, `WATCH_MS` 2 min).
- Two were `--restart` runs with a voice tweak. The first stopped at a check of the offline mark, which was then dropped. The second passed.
- One was a `--reject` run, with the server killed right after the agent's push.

Four `pnpm sim:live-board` runs, with `MAX_AGENTS=1`, `WATCH_MS=300000` and `WATCH_GRACE_MS=30000`:

- The first never queued the second incident. It is not in the table.
- The second exposed the watch missing errors, since fixed.
- The third stopped at a check of the last screen, since fixed, after the rollback had merged.
- The fourth passed.

How the times were read:

- Times on the lens come from polling the simulator's console every 0.5 s.
- The voice audio was speech synthesized with `say` and sent by the rig. So the voice tweak is timed from when the rig sent it, which is when the plugin sends it after the ring's release.
- Server times come from the server's log, stamped as each line arrived.

With two to eight values, a row gives no typical value. Read it as the values it lists.

### Final series

`pnpm sim:live` run from `main` on 2026-11-26: three accept runs and one `--reject` run, driven on the simulator lens.

The voice audio in these runs was speech synthesized on the Mac with `say`, not a person at a microphone. The numbers were read from the console and are not in this repository.

### run1.log

One run on 2026-11-25. Its log is kept outside version control (`artifacts/live/run1.log`, git-ignored).

### Poll series

Six runs of `pnpm demo:up` and the crash trigger on 2026-11-27. Three ran with `SENTRY_POLL` on and three with it off. Each started after `pnpm demo:reset` and a fresh stack.

The clock starts when the trigger request is sent. It stops when `/api/incidents/active` first shows the incident.

Each run posted to Slack and opened a Draft PR.

### Earlier console runs

Live runs on 2026-11-25 and 2026-11-26, before the final series. They were read from the console and not kept.

## The numbers

| What | Measured | Runs |
| --- | --- | --- |
| Crash to incident opened by the poller, one crash | 7.2, 8.3, 7.3, 6.6 and 7.6 s (INC-205, 206, 215, 216, 217) | Board series, five `sim:live` runs |
| Crash to incident opened by the poller, two crashes 2 s apart | first 7.5, 8.2 and 7.9 s; second about 7.8, 8.7 and 7.9 s after its own trigger (INC-209 to 214) | Board series, three `sim:live-board` runs |
| Crash to Sentry's alert at the webhook, one crash (each time the poller had opened the incident and the alert counted as a repeat) | 24.5, 17.6, 19.1 and 17.7 s | Board series, four `sim:live` runs with stamped logs |
| Crash to the cockpit on the lens, with a real Draft PR and the sparkline | 20.0, 21.5, 21.0 and 21.5 s (PRs #54, #56, #72, #74) | Board series, four `sim:live` runs; the `--reject` run with the kill took 41.6 s and is left out |
| Incident opened to the Draft PR (the agent's run, the push and the PR) | 13.0, 13.5 and 14.4 s (PRs #56, #72, #74) | Board series, three `sim:live` runs with stamped logs |
| Voice tweak sent to the changed fix line on the lens | 13.5 and 16.0 s | Board series, two `sim:live` runs |
| Hold released to the merge on GitHub (the server's `mergedAt`, after the 3 s undo window) | fix 8.2, 8.3, 8.2, 7.9, 7.9, 8.6, 9.0 and 8.6 s; revert 8.7 s | Board series, three `sim:live` and three `sim:live-board` runs |
| Hold released to the rolled-back cockpit on the lens | 9.0 s (rollback PR #71) | Board series, the passing `sim:live-board` run |
| Merge on `main` to the other incident's fix re-tested and pushed | about 4.1 and 4.1 s (PRs #66, #70, 19/19 tests) | Board series, two `sim:live-board` runs |
| The watch with no further crash, merge to resolved | 5 min 1 s (`WATCH_MS` 5 min) and 2 min 1 s (`WATCH_MS` 2 min) | Board series, two `sim:live` runs |
| The same crash again after the grace period to the incident regressed, then to its rollback tested | 18.1 s, then 24.1 s; and 18.1 s, then 24.1 s (12 errors each time) | Board series, two `sim:live-board` runs |
| Crash to cockpit on the lens, accept runs | 25.0, 28.0 and 30.0 s (PRs #40, #41, #42) | Final series |
| Crash to resolved on the lens, accept runs, each with a voice tweak | 52.9, 52.9 and 58.0 s; each PR merged with two commits, the fix and the voice tweak | Final series |
| Crash to cockpit, then to escalated, reject run | 27.5 s, then 30.1 s (PR #43, closed) | Final series |
| Time to resolve from the alert, as Notion recorded it | 38, 37 and 38 s | Final series |
| Crash to incident opened, polling on (the poller opened each one) | 7.7, 7.6 and 6.4 s; the webhook arrived at 20.5, 22.2 and 16.8 s and was ignored as a duplicate | Poll series |
| Crash to incident opened, polling off (the webhook) | 16.7, 25.6 and 22.9 s | Poll series |
| Crash to Sentry alert at the webhook | 24.2 s | run1.log |
| Alert to Draft PR on the lens (agent run) | 11.7 s | run1.log |
| Crash to cockpit | 35.9 s | run1.log |
| Undo window | 3.0 s (`undo_window` at 69.8 s, `executing`, the old name of `merging`, at 72.8 s) | run1.log |
| Crash to Sentry alert at the webhook | about 16 to 25 s, median about 19 s | Earlier console runs |
| Alert to Draft PR on the lens (agent run) | about 11 to 13 s | Earlier console runs |
| Crash to cockpit | about 30 s | Earlier console runs |
| Trigger to cockpit on the lens | 25.0, 27.0 and 32.5 s | An earlier `sim:live` series of three runs |
| Voice tweak sent to the changed fix line on the lens | 12.4 s | One earlier `sim:live` run |
| Undo window on the lens to the resolved screen: the 3 s undo window, then the merge, Slack and Notion | 7.9 s | One earlier `sim:live` run |
| Voice tweak, ring release to the updated cockpit, real model | about 12 s | Earlier console runs |
| Deepgram transcription of one spoken sentence | about 1.5 s | `stt:smoke` |
| Accept hold, press to `ACCEPT_FIX` (now `ACCEPT`) at the hub | 2005 to 2009 ms | Simulator, `sim:restore` |

## Where the time goes

The spec hoped for about 15 s from crash to cockpit. Most of the gap is Sentry's alert.

The server polls Sentry's issue list once a second. The poll opened the incident 6.4 to 8.7 s after the crash in every run. The webhook took 16.7 to 25.6 s.

With polling on, crash to cockpit on the lens was 20.0 to 21.5 s in four runs. Of that, incident opened to Draft PR (the agent's run and the PR) took 13.0 to 14.4 s in the three runs with stamped logs.

## Sentry's rate limit

The rate limit was read from the `X-Sentry-Rate-Limit-*` headers of real calls on 2026-11-27.

It applies per endpoint, in a window of 1 second. The reset header moves on each second.

| Endpoint | Requests per second |
| --- | --- |
| The organization issue list the poller uses | 20 |
| An issue's latest event | 15 |
| The project issue list | 5 |

At most 25 requests may run concurrently. One list call takes about 0.5 s.

One poll a second uses a twentieth of the list's limit. The poller backs off on 429 and on any other failure, doubling its wait up to 30 s.

## Not yet measured

- Any of these numbers on G2 hardware.
- Bluetooth latency between the phone and the glasses.
- How long the phone keeps the plugin alive while locked.

What else was not verified is in [Limits](limits.md).
