# OnCall HUD

OnCall HUD turns a production crash into a reviewed fix that an on-call engineer approves from Even G2 glasses. A Sentry alert starts a Claude agent that finds the cause, edits the code, runs the tests and opens a GitHub Draft PR. The glasses show the error rate, the cause and the fix on one card, and the engineer accepts, revises by voice or rejects it with the ring.

From crash to merged PR:

1. A request crashes `checkout-api`, and the Sentry SDK in that app reports the error.
2. A Sentry issue alert calls `POST /webhooks/sentry` on the OnCall HUD server, which checks the signature and opens an incident.
3. The server posts a triage message in a Slack thread, adds a row to the Notion incident log and looks for a matching Notion runbook.
4. The Claude agent reads the stack trace and the repository, edits the code, adds a test, runs the suite and pushes a branch. The server opens a Draft PR.
5. The glasses show the cockpit: a sparkline of errors per minute from the Sentry stats API, a one-line cause, a one-line fix and the test count.
6. Optionally, the engineer holds the ring and speaks a change. Deepgram transcribes it, the agent revises the same PR and reruns the tests, and the card updates.
7. The engineer opens the accept screen and holds for 2 seconds. A 3-second undo window follows.
8. The server marks the PR ready for review and squash-merges it, posts the result to Slack and writes a Notion post-mortem.

## What is real

These services are called for real when their credentials are set. Each one has a fake adapter that the tests and the no-credential mode use.

| Service | What the server does with it | Code |
| --- | --- | --- |
| Sentry | Receives the issue alert webhook (HMAC-checked), reads errors per minute from `events-stats`, resolves open issues on `demo:reset` | `apps/server/src/sentry.ts`, `sentry-api.ts` |
| Claude | Runs the remediation agent through the Anthropic Messages API (`messages.create` with tools) | `apps/server/src/fixer/` |
| GitHub | Pushes the fix branch, opens a Draft PR, marks it ready and squash-merges it, or closes it with a note | `apps/server/src/github.ts` |
| Notion | Searches runbooks, writes the incident log row, marks it as needing a human, writes the post-mortem page | `apps/server/src/notion/` |
| Slack | Posts the triage message, then threads the ready, tweaked, resolved and escalated messages under it | `apps/server/src/slack.ts` |
| Deepgram | Transcribes the voice tweak (pre-recorded API, model `nova-3` unless `DEEPGRAM_MODEL` says otherwise) | `apps/server/src/deepgram.ts` |

The glasses side runs on the Even Hub simulator 0.9.5, not on G2 hardware. Every screen, gesture and timing in this repository comes from the simulator. There is no Telegram or Discord adapter.

## Safety model

This is what the code enforces, with the file that enforces it.

- The agent has five tools: `read_file`, `replace_in_file`, `write_file`, `run_tests` and `submit`. It has no shell tool and no network tool (`apps/server/src/fixer/agent.ts`).
- `submit` is refused in code unless the last `run_tests` came after the last edit, every test passed, the suite has more tests than before the edits (a revision may not have fewer), a non-test source file differs from `main`, and the cause and fix lines fit their 38 and 42 character limits (`agent.ts`, `checkSubmit`).
- The agent may not edit `package.json`, `.npmrc` or a lockfile (`apps/server/src/fixer/workspace.ts`).
- The agent only ever opens a Draft PR. Nothing merges without the engineer's accept.
- Accept needs a 2-second hold on the accept screen. The plugin measures the hold, because only it sees the press and release. The server then owns a 3-second undo window: it holds the incident in `undo_window` and merges only when its own timer fires (`packages/protocol/src/transition.ts`, `apps/server/src/incident-service.ts`).
- Reject closes the PR with a note, posts a Slack message that mentions the backup on-call handle (`BACKUP_HANDLE`), and marks the Notion incident as needing a human. The page is a Slack mention; nothing places a call.
- The alert, stack trace, file contents and commit messages go into the prompt inside tags labelled untrusted, and the system prompt tells the model not to follow instructions in them (`apps/server/src/fixer/prompt.ts`). This is an instruction to the model, not an enforced boundary.
- The test run is not sandboxed. `npm ci` runs with `--ignore-scripts`, and both install and tests run with an environment stripped to `PATH`, `HOME`, `TMPDIR` and `LANG` plus `CI=1`, so no token or key reaches the code under test (`workspace.ts`, `sandboxEnv`). The tests can still read the file system and use the network.
- Every incident change goes through one pure function, `transition(incident, event)`. A command that the current phase does not accept returns an error and changes nothing (`packages/protocol/src/transition.ts`).
- The plugin sends no command other than `SYNC` unless its socket is open and it holds a snapshot the server sent in this session. A snapshot restored from storage after a restart is shown, marked `Saved HH:MM`, but accept, reject, undo, runbook checks and voice are refused until the server confirms it (`apps/plugin/src/reduce.ts`).

## Measured numbers

The live numbers come from the project's runs against real Sentry, Claude, GitHub, Slack, Notion and Deepgram on 2026-11-25 and 2026-11-26. One run log is kept outside version control (`artifacts/live/run1.log`, git-ignored); the other runs were read from the console and are not in this repository.

| What | Measured |
| --- | --- |
| Crash to Sentry alert at the webhook | about 16 to 25 s, median about 19 s (24.2 s in `run1.log`) |
| Alert to Draft PR on the lens (agent run) | about 11 to 13 s (11.7 s in `run1.log`) |
| Crash to cockpit card | about 30 s (35.9 s in `run1.log`). The spec hoped for about 15 s. |
| Voice tweak, ring release to the updated card, real model | about 12 s |
| Deepgram transcription of one spoken sentence (`stt:smoke`) | about 1.5 s |
| Undo window | 3.0 s (`run1.log`: `undo_window` at 69.8 s, `executing` at 72.8 s) |
| Accept hold, press to `ACCEPT_FIX` at the hub | 2005 to 2009 ms on the simulator (`docs/even-hub-notes.md`, `sim:restore`) |

Not yet measured: any of these on G2 hardware, Bluetooth latency between phone and glasses, and how long the phone keeps the plugin alive while locked.

## How it differs from spec.md

- The server sends one `INCIDENT_UPDATE` message carrying the whole incident snapshot, plus `STANDBY` and `ERROR`, instead of separate `AGENT_PROGRESS`, `INCIDENT_READY` and `INCIDENT_RESOLVED` messages (`packages/protocol/src/messages.ts`).
- The plugin draws the sparkline from the error series with `renderSparkline`; the server sends numbers, not an image.
- The sparkline is 280x128, not 288x144, so it fits beside the right-hand panel (`apps/plugin/src/screens/cockpit.ts`).
- The cockpit shows the cause line without a `CAUSE:` label.
- `demo:reset` resolves the open Sentry issues in the demo project instead of deleting them, so the next crash regresses the issue and the alert fires again.
- Accept marks the Draft PR ready for review and merges it. It does not submit an approving review, because GitHub refuses an approval from the PR's own author. `ACCEPT_MODE=ready` stops after marking it ready.
- The lens names Slack without a channel name; the channels are configured on the server.
- The incident phases are `triaging`, `ready`, `tweaking`, `undo_window`, `executing`, `resolved`, `escalated` and `failed`. PLAN.md's `confirming_accept` became `undo_window` and `executing`.

## Architecture

| Path | Holds |
| --- | --- |
| `packages/protocol` | Incident types, the `transition` state machine, the WebSocket message schemas (zod), glass text limits and the sparkline renderer. No I/O. |
| `apps/server` | Hono HTTP server, the `/ws/hud` WebSocket hub, the incident service, ports with fake and real adapters, and the Claude remediation agent. |
| `apps/plugin` | The Even Hub plugin: Vite and TypeScript, a pure reducer from events to state, and screens as pure functions from state to SDK containers. |
| `demo/checkout-api` | The crash target, an Express app with a test suite and the Sentry SDK. It is pushed to its own GitHub repository. |

The incident state machine, as `packages/protocol/src/transition.ts` implements it:

```
triaging -> ready                      (agent submitted a fix)
triaging -> failed                     (agent gave up; a human is paged)
ready -> tweaking -> ready             (voice or text tweak; a failed tweak also returns to ready)
ready -> escalated                     (reject)
ready -> undo_window                   (accept after the 2 s hold)
undo_window -> ready                   (undo inside 3 s)
undo_window -> executing -> resolved   (the server's 3 s timer fired, then the merge)
executing -> ready                     (the merge failed; the cockpit shows why)
```

Ports and adapters. Config picks the real adapter when all of its credentials are set, otherwise the fake (`apps/server/src/compose.ts`).

| Port | Real adapter | Needs |
| --- | --- | --- |
| `Fixer` | Claude agent | Anthropic key and model, and GitHub |
| `SourceControl` | GitHub | `GITHUB_REPO`, `GITHUB_TOKEN` |
| `ChatChannel` | Slack | `SLACK_BOT_TOKEN` and both channel ids |
| `IncidentLog`, `Runbooks` | Notion | `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` |
| `Metrics` | Sentry stats | the Sentry group (see below) |
| `Transcriber` | Deepgram | `DEEPGRAM_API_KEY` |

Ports in use:

| Port | What |
| --- | --- |
| 8787 | The OnCall HUD server (`PORT`) |
| 5183 | The plugin's Vite server |
| 8781 | The demo app (`DEMO_APP_PORT`) |
| 9911 | Simulator automation API in the scenario scripts |
| 8795 | The scripted hub in `sim:standby`, `sim:screens`, `sim:restore` and `sim:build` |
| 8796 | The real server with fake adapters in `sim:e2e` |

## Setup from zero

Prerequisites: Node 22 or later, pnpm 11.24.0, git and npm. The live demo also needs `cloudflared` for the tunnel and the `sentry` CLI logged in as an owner of the organization (or `SENTRY_OWNER_TOKEN`) for `sentry:setup`. All commands run from `oncall-hud/`.

```
pnpm install
cp .env.example .env
```

`.env.example` describes every variable. The groups are all-or-nothing:

- Server: `PORT`, `SENTRY_WEBHOOK_SECRET` (required even in fake mode; any value works there), `SERVICES`.
- GitHub: `GITHUB_REPO` (owner/name of the demo repository) and `GITHUB_TOKEN` with contents and pull request write access. `ACCEPT_MODE` is `merge` or `ready`.
- Claude: `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`; `ANTHROPIC_BASE_URL` and `ANTHROPIC_EFFORT` are optional. The agent also needs the GitHub group.
- Slack: `SLACK_BOT_TOKEN` (scopes `chat:write`, `chat:write.public`), `SLACK_INCIDENTS_CHANNEL`, `SLACK_STATUS_CHANNEL`. `ONCALL_HANDLE` and `BACKUP_HANDLE` are the names the messages mention.
- Notion: `NOTION_TOKEN` and `NOTION_PARENT_PAGE_ID` of a page shared with the integration.
- Sentry: `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` with `SENTRY_WEBHOOK_SECRET`; `sentry:setup` writes the last three. `SENTRY_DSN` is for the demo app.
- Deepgram: `DEEPGRAM_API_KEY`, optional `DEEPGRAM_MODEL`.
- Demo: `DEMO_APP_URL` makes `trigger-crash` crash the real demo app instead of opening a fake incident.

One-time setup for the live services:

```
pnpm --filter @oncall-hud/server notion:setup    # creates the Runbooks and Incident Log databases
pnpm --filter @oncall-hud/server sentry:setup    # creates the integration and alert, writes ids to .env
(cd demo/checkout-api && npm ci)                 # dependencies for pnpm demo:app
pnpm demo:reset                                  # pushes the buggy 2.14.3 history to GITHUB_REPO
```

### Fake mode, no credentials

With only `SENTRY_WEBHOOK_SECRET` set, every adapter is its fake: a scripted agent, an in-memory PR, a fake transcriber that always hears one sentence.

```
pnpm check                    # typecheck, lint, unit and integration tests; no network
pnpm dev:server               # the server on 8787 with fake adapters
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

`pnpm check` includes a test that posts a signed webhook and follows the incident to `resolved` over a real WebSocket (`apps/server/src/server.test.ts`).

The plugin against that server, in the simulator: run `pnpm dev:plugin` and open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`.

The simulator scenarios start their own processes and need no credentials. Run them with `pnpm --filter @oncall-hud/plugin <script>`:

| Script | Checks |
| --- | --- |
| `sim:standby` | Standby, `SYNC` on tap, offline and reconnect, exit on double tap |
| `sim:screens` | Every screen against a scripted hub, the 2 s hold, undo, reject, runbook, voice |
| `sim:e2e` | The real server with fake adapters, from `trigger-crash` to resolved, with a voice tweak |
| `sim:restore` | Kills and relaunches the simulator with the hub down, checks the saved cockpit and that a hold sends nothing until the hub is back |
| `sim:build` | The standby checks against a production build served by `vite preview` |

### Live demo

Each in its own terminal:

```
pnpm demo:app       # demo/checkout-api on 8781, reporting to Sentry
pnpm dev:server     # the server on 8787 with the real adapters
pnpm demo:tunnel    # cloudflared tunnel; points the Sentry webhook at it
pnpm demo:reset     # between runs: resets the repo, closes PRs, resolves Sentry issues
```

`pnpm demo:up` starts these together when present. `POST /api/demo/trigger-crash` on the server crashes the demo app when `DEMO_APP_URL` is set.

### Packaging the plugin

```
VITE_SERVER_URL=https://your-server.example pnpm --filter @oncall-hud/plugin run pack
```

This builds the plugin with that server URL, checks the build holds no probe page and no development logging, writes `apps/plugin/pkg/app.json` with that server's origin as the only network whitelist entry, and runs `evenhub pack` into `apps/plugin/pkg/oncall-hud-0.1.0.ehpk`. Packing needs no Even Hub login. Use `run pack`: `pnpm pack` alone is pnpm's own tarball command. The package has been built and its build checked in the simulator; it has not been installed on a phone.

## Simulator limits and what was not verified

- No G2 hardware or R1 ring was used. The simulator reports ring input as temple events, so every gesture here was driven through the simulator's automation API.
- The microphone delivered all-zero PCM in the automated runs (the built-in microphone of a closed MacBook), so the voice path was checked for chunk timing and length, not for speech. The Deepgram figure comes from `stt:smoke`, which sends one spoken sentence through the real API without the simulator.
- On the simulator, `FOREGROUND_ENTER` arrives when a system overlay opens and `FOREGROUND_EXIT` when it closes. The plugin hydrates on both and closes its socket only on the exit events.
- The simulator keeps `setLocalStorage` values only while its process runs. The plugin also saves the snapshot to the WebView's `localStorage`, which survives a relaunch; whether bridge storage survives a WebView restart on a phone is not known.
- `shutDownPageContainer(1)` clears the lens at once on the simulator, with no confirmation and no exit event.
- Locked-phone behaviour, Bluetooth latency and the hardware image limits are not verified. `docs/even-hub-notes.md` marks every such item with ☆.

## Even Hub API requests

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin is not in the foreground. Without it the plugin must stay open, or the engineer opens it from the Slack notification the glasses mirror.
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) visible on a head-up tilt.
