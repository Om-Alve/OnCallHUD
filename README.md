# OnCall HUD

**Demo video:** [On Call HUD, Even Realities Heads Up Hackathon](https://youtu.be/a02BT1VoLOs)

OnCall HUD turns a production crash into a reviewed fix that an on-call engineer approves from Even G2 glasses. A Sentry alert starts a Claude agent that finds the cause, edits the code, runs the tests and opens a GitHub Draft PR. The glasses show the error rate, the cause and the fix on one card. The engineer accepts the fix, revises it by voice or rejects it with the ring.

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

## Quick start

You need Node 22.19 or later and pnpm 11.24.0. Run every command from the repository's root. No credentials are needed. Without them every external service is a fake.

```
pnpm install
cp .env.example .env
# set OWNER_SECRET in .env to the output of: openssl rand -hex 32
pnpm check          # typecheck, lint and tests; no network
pnpm dev:server     # the server on port 8787 with fake adapters
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

To see the incident on the lens, run `pnpm dev:plugin` and open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`. The first launch shows a pairing code. Approve it with `pnpm --filter @oncall-hud/server pair <code> --name "My G2"`.

[Setup](docs/setup.md) covers the environment variables, the live services, the GitHub App, pairing and packaging. [Running](docs/running.md) covers fake mode, the simulator scenarios and the live demo.

## What is real

The server calls these services for real when their credentials are set. Each one has a fake adapter that the tests and the no-credential mode use.

| Service | What the server does with it | Code |
| --- | --- | --- |
| Sentry | Polls the project's unresolved issues, receives the issue alert webhook (HMAC-checked), reads errors per minute for the sparkline, and counts errors since the merge for the watch | `apps/server/src/sentry.ts`, `sentry-api.ts`, `sentry-poller.ts` |
| Claude | Runs the remediation agent on Pi Durable's harness, which calls the Anthropic Messages API through pi-ai's client | `apps/server/src/fixer/` |
| GitHub | Pushes the fix, revert and rollback branches, opens a Draft PR for each, re-tests a PR on a new `main`, marks a PR ready and squash-merges it, or closes it with a note. Authenticates as a GitHub App installation or with a personal token | `apps/server/src/github.ts` |
| Notion | Searches runbooks, writes the incident log row, marks it as needing a human, writes the post-mortem page | `apps/server/src/notion/` |
| Slack | Posts the triage message, then threads each later update under it | `apps/server/src/slack.ts` |
| Deepgram | Transcribes the voice tweak | `apps/server/src/deepgram.ts` |

The glasses side runs on the Even Hub simulator 0.9.5, not on G2 hardware. Every screen, gesture and timing in this repository comes from the simulator.

The whole flow has run against the real services, driven on the simulator lens. [Measured numbers](docs/measured-numbers.md) lists those runs and their timings. The crash opened an incident in 7 to 8 s and reached the cockpit on the lens in about 21 s. [Limits](docs/limits.md) lists what the simulator cannot show, what was not verified, and where the build differs from `spec.md`.

## Safety model

The agent proposes and the engineer decides. The code enforces these rules, and [Safety model](docs/safety-model.md) gives each one with the file that enforces it.

- The agent has five tools: `read_file`, `replace_in_file`, `write_file`, `run_tests` and `submit`. It has no shell tool and no network tool.
- `submit` is refused unless the tests ran after the last edit, every test passed and the suite grew.
- The agent cannot edit package manifests, lockfiles, the policy file or the test command's own script.
- The agent only opens Draft PRs. Nothing merges without a 2-second hold on the glasses, and a 3-second undo window follows.
- An accept merges only the commit that was tested, on the `main` it was tested on. If either moved, the server re-tests first.
- Only paired glasses can read or drive an incident. Each pair holds its own device token, which the owner can revoke.
- Reverts, rollbacks and re-tests run no model.
- The test run is not sandboxed. Point the server only at a repository whose `main` you trust.

## Architecture

| Path | Holds |
| --- | --- |
| `packages/protocol` | Incident types, the per-incident `transition` state machine, the board's functions, the WebSocket message schemas, the state file's schema and the sparkline renderer. No I/O. |
| `apps/server` | Hono HTTP server, the `/ws/hud` WebSocket hub, the incident service, ports with fake and real adapters, and the workshop (`src/fixer/`): the Claude agent and the mechanical revert, rollback and re-test. |
| `apps/plugin` | The Even Hub plugin: a pure reducer from events to state, and screens as pure functions from state to SDK containers. |
| `demo/checkout-api` | The crash target, an Express app with a test suite and the Sentry SDK. It is pushed to its own GitHub repository. |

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

The incident service holds every open incident. After each transition it compares the work that `pendingWork` lists with what is running, starts what appeared and cancels what went away. At boot it does the same from the state file, so a restart takes the same code path as a transition. After every change it writes the state file and sends every plugin one `BOARD` message with all open incidents in inbox order and the ten latest closed ones.

The plugin keeps only what the wearer is doing: the card in focus, the inbox cursor and which incidents it has seen. It draws everything else from the last `BOARD`.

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

## Tests

`pnpm check` runs the typecheck, the lint and the tests, with no network. The tests are end to end wherever the system allows it.

- `apps/server/src/server.test.ts` posts a signed Sentry webhook to a real server and follows the incident to `resolved` over a real WebSocket. It writes what it saw to `artifacts/server/crash-to-resolved.json`.
- `apps/server/src/incident-service.test.ts` runs the whole board against the fake adapters, with every restart rule.
- `apps/server/src/fixer/claude-workshop.test.ts` and `repositories.test.ts` run the workshop against local git repositories and real test runners, with a scripted model.
- `apps/server/src/demo-stack.test.ts` starts the demo stack's real processes. It needs `(cd demo/checkout-api && npm ci)` first and is skipped without it.
- The simulator scenarios (`pnpm sim:screens`, `sim:e2e`, `sim:pair` and the others in [Running](docs/running.md#simulator-scenarios)) drive the plugin on the simulator lens and save a screenshot of each step in `artifacts/sim/`.

The remaining unit tests each guard one rule that the end-to-end runs cannot reach, such as a refused state transition, a `submit` rule, a protected path or a token check.

## Documentation

| Page | Covers |
| --- | --- |
| [Setup](docs/setup.md) | Prerequisites, environment variables, the live services, the GitHub App, pairing the glasses, packaging the plugin |
| [Running](docs/running.md) | Fake mode, the simulator scenarios, the live demo and its control panel, the ports in use |
| [Safety model](docs/safety-model.md) | What the code enforces, and the repository's policy file `.oncall-hud.json` |
| [Measured numbers](docs/measured-numbers.md) | Timings from the live runs |
| [Limits](docs/limits.md) | Differences from `spec.md`, simulator limits and what was not verified |
| [Even Hub notes](docs/even-hub-notes.md) | What the simulator and the SDK do, found by experiment |

## Even Hub API requests

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin is not in the foreground. Without it the plugin must stay open, or the engineer opens it from the Slack notification the glasses mirror.
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) visible on a head-up tilt.
