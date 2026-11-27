# Architecture

This page covers how OnCall HUD works: the flow from a crash to a merged PR, the services it calls, the code layout, the incident state machine and the adapters. For an overview of the project, see the [README](../README.md). For what the code enforces, see [Safety model](safety-model.md).

## From crash to merged PR

1. A request crashes `checkout-api`, and the Sentry SDK in that app reports the error.
2. The server learns of the error by polling Sentry's issue list once a second. Sentry's issue alert arrives at `POST /webhooks/sentry` about 15 s later, and the server checks its signature. Both go through one intake. An alert for an issue that an open incident covers counts one more event on that incident. A new issue thrown in the same function of the same release joins that incident. Anything else opens a new incident.
3. The server posts a triage message in a Slack thread, adds a row to the Notion incident log and looks for a matching Notion runbook. At most `MAX_AGENTS` agents (default 2) diagnose at once. A further incident waits in the queue, most urgent first.
4. The Claude agent reads the stack trace and the repository, edits the code, adds a test, runs the suite and pushes a branch. The server opens a Draft PR. If the agent names the commit that introduced the bug, the server also reverts that commit on its own branch, runs the suite and opens a second Draft PR, with no model.
5. The glasses show the incident's card, the cockpit. It holds a sparkline of errors per minute, a one-line cause, and the fix and the revert with their test results. With more than one incident open, a double tap leads to the inbox, which lists the incidents by what needs the engineer first.
6. Optionally, the engineer holds the ring and speaks a change. Deepgram transcribes it, the agent revises the same PR and reruns the tests, and the cockpit updates.
7. The engineer picks the fix or the revert, opens the accept screen and holds for 2 seconds. A 3-second undo window follows. A double tap on the accept screen first opens the PR screen, which shows the changed files and the diff six lines at a time.
8. Merges on a repository run one at a time. The server checks that `main` has not moved past the commit the tests ran on, marks the PR ready for review, squash-merges it, closes the other proposal's PR and posts to Slack. Every other open incident whose proposals were tested on the old `main` re-tests them before they can be accepted.
9. The server then watches the incident's errors for `WATCH_MS` (default 5 minutes). If none come, it resolves the incident and writes a Notion post-mortem. If errors continue, it offers a rollback of the merge, with the same hold. A rollback, or keeping the merge, hands the incident to the backup on-call.

## The services it calls

The server calls these services for real when their credentials are set. Each one has a fake adapter that the tests and the no-credential mode use.

| Service | What the server does with it | Code |
| --- | --- | --- |
| Sentry | Polls the project's unresolved issues, receives the issue alert webhook (HMAC-checked), reads errors per minute for the sparkline, and counts errors since the merge for the watch | `apps/server/src/sentry.ts`, `sentry-api.ts`, `sentry-poller.ts` |
| Claude | Runs the remediation agent on Pi Durable's harness, which calls the Anthropic Messages API through pi-ai's client | `apps/server/src/fixer/` |
| GitHub | Pushes the fix, revert and rollback branches, opens a Draft PR for each, re-tests a PR on a new `main`, marks a PR ready and squash-merges it, or closes it with a note. Authenticates as a GitHub App installation or with a personal token | `apps/server/src/github.ts` |
| Notion | Searches runbooks, writes the incident log row, marks it as needing a human, writes the post-mortem page | `apps/server/src/notion/` |
| Slack | Posts the triage message, then threads each later update under it | `apps/server/src/slack.ts` |
| Deepgram | Transcribes the voice tweak | `apps/server/src/deepgram.ts` |

## Code layout

| Path | Holds |
| --- | --- |
| `packages/protocol` | Incident types, the per-incident `transition` state machine, the board's functions, the WebSocket message schemas, the state file's schema and the sparkline renderer. No I/O. |
| `apps/server` | Hono HTTP server, the `/ws/hud` WebSocket hub, the incident service, ports with fake and real adapters, and the workshop (`src/fixer/`): the Claude agent and the mechanical revert, rollback and re-test. |
| `apps/plugin` | The Even Hub plugin: a pure reducer from events to state, and screens as pure functions from state to SDK containers. |
| `demo/checkout-api` | The crash target, an Express app with a test suite and the Sentry SDK. It is pushed to its own GitHub repository. |

## The incident state machine

Every incident change goes through one pure function, `transition(incident, event)` in `packages/protocol/src/transition.ts`. A command that the current phase does not accept returns an error and changes nothing.

```
queued -> diagnosing                   (an agent came free)
diagnosing -> ready                    (the agent submitted a fix, a suspect commit or both)
diagnosing -> failed                   (the agent gave up; a human is paged)
ready -> failed                        (the only proposal was a revert, and it failed)
ready -> escalated                     (reject; every PR is closed)
ready -> undo_window                   (accept of the fix or the revert after the 2 s hold)
undo_window -> ready                   (undo inside 3 s, or main moved: re-test first)
undo_window -> merging -> watching     (the server's 3 s timer fired, then the merge)
merging -> ready                       (the merge failed or main moved; the cockpit shows why)
watching -> resolved                   (no errors for the watch after the grace period)
watching -> regressed                  (errors continued; a rollback is prepared)
regressed -> undo_window -> merging -> escalated   (the rollback was accepted and merged)
undo_window, merging -> regressed      (the rollback's accept was undone, or its merge failed)
regressed -> escalated                 (the engineer kept the merge)
```

## The incident service and the plugin

The incident service holds every open incident. After each transition it compares the work that `pendingWork` lists with what is running, starts what appeared and cancels what went away. At boot it does the same from the state file, so a restart takes the same code path as a transition. After every change it writes the state file and sends every plugin one `BOARD` message with all open incidents in inbox order and the ten latest closed ones.

The plugin keeps only what the wearer is doing: the card in focus, the inbox cursor and which incidents it has seen. It draws everything else from the last `BOARD`.

## Ports and adapters

Config picks the real adapter for a port when all of its credentials are set, and the fake otherwise (`apps/server/src/compose.ts`).

| Port | Real adapter | Needs |
| --- | --- | --- |
| `Workshop` | Claude agent, git and the test runner on a checkout | Anthropic key and model, and GitHub |
| `SourceControl` | GitHub | `GITHUB_REPO` with the GitHub App group or `GITHUB_TOKEN` |
| `ChatChannel` | Slack | `SLACK_BOT_TOKEN` and both channel ids |
| `IncidentLog`, `Runbooks` | Notion | `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` |
| `Metrics` | Sentry stats | the Sentry group |
| `AlertSource` | Sentry issue poller | the Sentry group, unless `SENTRY_POLL=off` |
| `Transcriber` | Deepgram | `DEEPGRAM_API_KEY` |
