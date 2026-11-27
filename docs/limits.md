# Limits

This page lists where the build differs from spec.md, what the simulator cannot show, what was not verified, and what the project asks of Even Hub. For an overview of the project, see the [README](../README.md).

## How it differs from spec.md

### Messages and the sparkline

- The server sends one `BOARD` message and `ERROR`, instead of separate `AGENT_PROGRESS`, `INCIDENT_READY` and `INCIDENT_RESOLVED` messages (`packages/protocol/src/messages.ts`). `BOARD` carries every open incident in inbox order and the latest closed ones.
- The plugin draws the sparkline from the error series with `renderSparkline`. The server sends numbers, not an image.
- The sparkline is 280x128, not 288x144, so it fits beside the right-hand panel (`apps/plugin/src/screens/cockpit.ts`).
- The cockpit shows the cause line without a `CAUSE:` label.

### Accept and the PR

- Accept marks the Draft PR ready for review and merges it. It does not submit an approving review, because GitHub refuses an approval from the PR's own author.
- With `ACCEPT_MODE=ready`, the server only marks the PR ready and says so in the incident's Slack thread. It keeps the incident merging (`Merging PR #41…` on the lens) until someone merges the PR on GitHub. The watch starts then. A PR closed on GitHub instead returns the incident to ready with that reason.
- The accept screen leads to a PR screen with the diff (double tap). spec.md has no such screen. The lens has one colour, so three things mark the diff: its title line; a gutter with `■`, `+` and `-`; and three brightness levels. Headings and added lines are brightest, context is dimmer, and removed lines are dimmest.

### Other differences

- `demo:reset` resolves the open Sentry issues in the demo project instead of deleting them. So the next crash regresses the issue and the alert fires again.
- The lens names Slack without a channel name. The channels are configured on the server.
- The incident phases are `queued`, `diagnosing`, `ready`, `undo_window`, `merging`, `watching`, `regressed`, `resolved`, `escalated` and `failed` (PLAN-2.md section 2). The `confirming_accept` phase of an earlier build plan, since deleted, became `undo_window` and `merging`.

## Simulator limits

### Hardware

- No G2 hardware or R1 ring was used. The simulator reports ring input as temple events. So every gesture here was driven through the simulator's automation API.
- Locked-phone behaviour, Bluetooth latency and the hardware image limits are not verified. `docs/even-hub-notes.md` marks every such item with ☆.

### Screenshots

The scenarios write the glasses screenshots to `artifacts/sim/`. That directory is git-ignored, so a clone has none until a scenario runs; see [Running](running.md#screenshots).

They are transparent PNGs with green ink. View them on a black background. On a white one, the dim text all but disappears.

### The microphone

The microphone delivered all-zero PCM in the automated runs until 2026-11-25. It was the built-in microphone of a closed MacBook. So the voice path in the simulator was checked for chunk timing and length, not for speech.

With a live microphone, the first chunk arrives about 300 ms after the microphone opens. With a muted one it arrives after about 200 ms.

Speech reaches Deepgram in `stt:smoke` and in `sim:live`. Both send a sentence synthesized by macOS `say`, without the simulator's microphone.

### Lifecycle events

On the simulator, `FOREGROUND_ENTER` arrives when a system overlay opens, and `FOREGROUND_EXIT` when it closes.

The plugin hydrates on both. Neither closes its socket. The plugin closes its socket only on `SYSTEM_EXIT` and `ABNORMAL_EXIT` (`apps/plugin/src/input.ts`, `apps/plugin/src/reduce.ts`).

`shutDownPageContainer(1)` clears the lens at once on the simulator, with no confirmation and no exit event.

### Storage

The simulator keeps `setLocalStorage` values only while its process runs.

The plugin also saves the last `BOARD` to the WebView's `localStorage`, which survives a relaunch.

Whether bridge storage survives a WebView restart on a phone is not known.

### Late ring presses

The simulator sometimes hands a ring press to the plugin a few hundred ms late, and then holds up its timers.

So the plugin also completes an accept hold on a release that comes after 2 s, not only on the tick at 2 s. `sim:screens` allows `ACCEPT` up to 2.8 s after the rig posted the press, never before 2 s.

### The inbox

The inbox gives each incident two lines (`board-2-inbox.png`):

1. Its severity, id, service, issue count and status.
2. What broke, with the peak error rate. Before the diagnosis, what broke is the alert's title. After it, it is the agent's cause. After the merge, it is the merged change.

That fits three incidents at once. With more, the window scrolls with the cursor, and the title says how many are above and below.

Each row is its own container, so the row under the cursor is brighter than the others. The simulator's brightness levels are close, though (`docs/even-hub-notes.md`), and the `▶` does most of the work.

The inbox places the status and the rate at the right end with spaces. So their right edges line up only to within a few pixels.

## What was not verified

### Restarts against GitHub

The restart rules are tested against the fake GitHub. For the workshop's side they are also tested against local bare git repositories (`apps/server/src/incident-service.test.ts`, `apps/server/src/fixer/claude-workshop.test.ts`).

Against GitHub itself, on 2026-11-27:

- A stop with an incident ready, its fix and revert pushed and tested, restored the same proposals at the same heads. It posted in the same Slack thread and put the same cockpit back on the lens.
- A SIGKILL right after the agent's push left a Draft PR (#76). The next start closed it with the leftover note. The diagnosis that ran again opened the only PR (#77).
- A record of a branch already deleted on GitHub was dropped at the start without an error.
- A close that failed once with `fetch failed` was retried only at the next start. That led to the retry while running.

Not run against GitHub:

- a recorded push taken up after a stop: the revision or re-test pushed but not saved, a window of milliseconds;
- `ACCEPT_MODE=ready`;
- the GitHub App.

### Slack

The bot token has no `channels:history` scope. So the live runs checked from the server's log that each message went to the incident's thread (`slack: posted <ts> in <channel> thread <ts>`). They did not check what the thread reads.

The texts are those of `apps/server/src/chat-text.ts`.

The `.env` used names the same channel for incidents and status. So posting to a second status channel did not run.

### The quantity crash's revert

The demo app's quantity crash names the commit that brought it in, `Let clients change a line's quantity`. The agent named it in every board run.

The demo repository's policy file refuses its revert (`maxFiles: 4`), because the commit touches 5 files. So the lens offers that incident only the fix, with `Revert refused: the change touches 5 files; this repository allows at most 4` on the panel.

That is the policy working. A revert of the empty-cart commit (3 files) is offered, and was accepted live.

### The offline mark after a restart

In `sim:live --restart`, the lens showed `WS ×` while the server was down (`live-…-R-offline.png`). No page with it reached the rig's console log, though. So the run reports the mark rather than checks it.

### Not yet measured

The timings not yet measured are listed in [Measured numbers](measured-numbers.md#not-yet-measured).

## API requests to Even Hub

These would close the gaps the plugin works around today.

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin is not in the foreground. Without it the plugin must stay open, or the engineer opens it from the Slack notification the glasses mirror.
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) visible on a head-up tilt.
