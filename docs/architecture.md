# Architecture

This page follows a crash all the way to a merged PR, then covers the services the server calls, the code layout, the incident state machine, the phone page, the adapters and the timings. For what the code enforces, see [Safety model](safety-model.md).

## From crash to merged PR

1. A request crashes `checkout-api`, and the Sentry SDK in the app reports the error.
2. The server finds out about the error by polling Sentry's issue list once a second. Sentry's own issue alert reaches `POST /webhooks/sentry` about 15 s later, and the server checks its signature. Both go through the same intake. If an open incident already covers the issue, the alert counts as one more event on that incident. A new issue joins an open incident if it was thrown in the same function of the same release. Anything else opens a new incident.
3. The server posts a triage message in a Slack thread, adds a row to the Notion incident log and looks for a matching Notion runbook. The runbook is the agent's reference, with the page's description of the service and its steps. The lens doesn't show it. The runbook seeded for `checkout-api` describes the service and the steps of a root cause analysis, not a fix. Up to `MAX_AGENTS` agents (2 by default) diagnose at once, and any further incident waits in the queue, most urgent first.
4. The Claude agent reads the stack trace and the repository, edits the code, adds a test, runs the suite and pushes a branch, and the server opens a Draft PR. If the agent names the commit that introduced the bug, the server also reverts that commit on its own branch, runs the suite and opens a second Draft PR. No model is involved in the revert.
5. Your glasses show the incident's card, called the cockpit. It has a sparkline of errors per minute, a one-line cause, and the fix and the revert with their test results. When more than one incident is open, a double tap takes you to the inbox, which lists them by what needs you first.
6. If you want something changed, you can hold the ring and say it. Deepgram transcribes it and the lens shows you the words. A tap sends them, a hold records again, and a double tap drops them. Once you send them, the agent revises the same PR and reruns the tests, and the cockpit updates.
7. You pick the fix or the revert, open the accept screen and hold for 2 seconds. A 3-second undo window follows. A double tap on the accept screen first opens the PR screen, which shows the changed files and the diff six lines at a time.
8. Merges on a repository run one at a time. The server checks that `main` hasn't moved past the commit the tests ran on, marks the PR ready for review, squash-merges it, closes the other proposal's PR and posts to Slack. Any other open incident whose proposals were tested on the old `main` re-tests them before you can accept them.
9. The server then watches the incident's errors for `WATCH_MS` (5 minutes by default). If none come in, it resolves the incident and writes a Notion post-mortem. If the errors keep coming, it offers to roll back the merge, behind the same hold. Whether you roll back or keep the merge, the incident then goes to the backup on-call.

## The services it calls

The server calls each of these for real when its credentials are set. Otherwise it uses a fake adapter, the same one the tests use.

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
| `apps/server` | Hono HTTP server, the `/ws/hud` WebSocket hub, the incident service, ports with fake and real adapters, the workshop (`src/fixer/`): the Claude agent and the mechanical revert, rollback and re-test, and the phone page at `/oncall`. |
| `apps/plugin` | The Even Hub plugin: a pure reducer from events to state, and screens as pure functions from state to SDK containers. |
| `apps/site` | The landing page at oncallhud.omalve.com and its simulator, which runs the incident service with the fake adapters and the plugin's reducer and screens in the browser. |
| `demo/checkout-api`, `demo/inventory-api` | The crash targets, two Express apps, each with a test suite and the Sentry SDK. Each is pushed to its own GitHub repository and reports to its own Sentry project. |

## The incident state machine

Every change to an incident goes through one pure function, `transition(incident, event)` in `packages/protocol/src/transition.ts`. If the current phase doesn't accept a command, the command returns an error and changes nothing.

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

The incident service holds every open incident, whichever repository it is on. An incident takes its repository from its Sentry project (`apps/server/src/repositories.ts`), and its work, its merge and its reads of `main` go to that repository's GitHub client and workshop. After each transition it compares the work `pendingWork` lists with what's running, starts anything new and cancels anything that's gone. It does the same from the state file at boot, so a restart goes through the same code path as a transition. After every change it writes the state file and sends every plugin one `BOARD` message with all open incidents in inbox order and the ten latest closed ones.

The plugin only keeps track of what the wearer is doing: the card in focus, the inbox cursor and which incidents it has seen. Everything else it draws from the last `BOARD`.

## The phone page

`GET /oncall` is a second surface for the same board, for when the plugin is closed (`apps/server/src/oncall-page.ts`). The browser pairs as a device through the same `/pair/*` routes as the glasses and opens the same `/ws/hud` socket, so its commands go through the same state machine and are stamped with its device name.

The page doesn't read the `BOARD` itself. Each `BOARD` on the socket only tells it that something changed, and it then fetches `GET /api/oncall`. That answer is a view the server computes from the board (`apps/server/src/oncall-view.ts`): for each incident, its lines, its proposals with their diffs, and for each proposal either the PR head an accept must name or the reason it can't be accepted, from the protocol's `acceptable`. So the page's script holds no rule about incidents (`apps/server/src/oncall-client.js`).

With `SERVER_URL` set, the Slack messages for a ready fix and for errors after a merge link to the incident on the page. They say `No glasses are connected` when no paired device has a socket open at that moment.

## Ports and adapters

Config picks the real adapter for a port when all of its credentials are set, and the fake one otherwise (`apps/server/src/compose.ts`). The one exception is `Runbooks` without Notion. The fake runbooks belong to the fake agent's stories, so they only go with the fake `Workshop`. A real agent's incident gets no runbook.

| Port | Real adapter | Needs |
| --- | --- | --- |
| `Workshop` | Claude agent, git and the test runner on a checkout | Anthropic key and model, and GitHub |
| `SourceControl` | GitHub | `GITHUB_REPO` with the GitHub App group or `GITHUB_TOKEN` |
| `ChatChannel` | Slack | `SLACK_BOT_TOKEN` and both channel ids |
| `IncidentLog`, `Runbooks` | Notion | `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` |
| `Metrics` | Sentry stats | the Sentry group |
| `AlertSource` | Sentry issue poller | the Sentry group, unless `SENTRY_POLL=off` |
| `Transcriber` | Deepgram | `DEEPGRAM_API_KEY` |

## Timings

These are typical times from live runs against the real services, with the plugin on the simulator:

| Step | Time |
| --- | --- |
| Crash to incident opened, by the poll of Sentry's issue list | 7 to 8 s |
| Crash to Sentry's alert at the webhook | 17 to 25 s |
| Incident opened to Draft PR: the agent's run, the push and the PR | 13 to 14 s |
| Crash to the fix on the lens | 20 to 22 s |
| Voice tweak to the revised fix on the lens, without the time you take to confirm the words | 13 to 27 s; the longer runs are those where the agent reads other files first |
| Hold released to the merge on GitHub, with the 3 s undo window | 7 to 9 s |
| Two crashes in two services to both fixes on the lens, with an agent on each repository | 31 to 39 s |

Sentry's alert is the slow step, which is why the server also polls Sentry's issue list once a second. Sentry allows 20 requests a second on that endpoint. On a 429, or any other failure, the poller backs off and doubles its wait, up to 30 s.
