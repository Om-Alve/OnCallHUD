# OnCall HUD build plan

> **Superseded by [PLAN-2.md](PLAN-2.md).** This plan built the single-incident version: one incident at a time, `triaging → ready → confirming_accept → resolved`, and the `STANDBY` and `INCIDENT_UPDATE` messages. All of that has been replaced by the board, and its code is deleted. The plan is kept as the record of how the first version was built; its state machine, protocol and phase checks no longer describe the code.

This plan turns `spec.md` into 14 phases. Each phase is one to three commits and ends in a check that someone can rerun. An orchestrator writes the briefs, reviews every diff and runs every check. Claude Opus agents write the code.

## Definition of done

Both statements must hold.

1. With no credentials, `pnpm check` passes. It typechecks, lints, runs the unit tests, and runs the fake loop from a signed Sentry webhook to `INCIDENT_RESOLVED` over a real WebSocket.
2. With credentials, three runs in a row pass after `pnpm demo:reset`, with no manual rescue. A run is: trigger the crash in `checkout-api`, Sentry calls the webhook, the simulator shows the cockpit with a sparkline, a cause line, a fix line and a real Draft PR number within 60 seconds, a voice tweak updates that PR, and a 2-second hold merges it, posts to Slack or Telegram, and writes a Notion post-mortem. A fourth run rejects instead and the PR closes.

## Decisions that shape every phase

**Layout.** A pnpm workspace under `oncall-hud/`.

| Path | Holds |
| --- | --- |
| `packages/protocol` | Incident types, the incident state machine, WebSocket message schemas, glass text limits, the sparkline renderer. No I/O. |
| `apps/server` | Hono HTTP server, WebSocket hub, incident store, integration ports with fake and real adapters, the Claude remediation agent. |
| `apps/plugin` | Vite and TypeScript Even Hub plugin. Screens are pure functions from view state to SDK containers. |
| `demo/checkout-api` | The crash target. A script pushes it to its own GitHub repo and resets that repo to the buggy commit. |

**The incident is a state machine.** One discriminated union on `phase`, one pure `transition(incident, event)` function, and a table of which commands each phase accepts. The server and the plugin both import it. An illegal command returns an error value and changes nothing.

```
triaging -> ready -> confirming_accept -> resolved
               |  \-> tweaking -> ready
               |  \-> escalated            (reject)
triaging -> failed                         (agent gave up, page a human)
confirming_accept -> ready                 (undo inside 3 seconds)
```

The server owns the 3-second undo window. The plugin owns the 2-second hold, because only the plugin sees `LONG_PRESS_EVENT` and `LONG_PRESS_RELEASE_EVENT`.

**Every outside service sits behind a port.** `SourceControl`, `ChatChannel`, `Knowledge` (Notion), `Transcriber`, `Metrics` (Sentry stats) and `Fixer` (the Claude agent) each have a fake adapter and a real adapter. Config picks the real adapter when its credentials exist. The fake loop is the test bed and the fallback for the demo video.

**The WebSocket protocol is one zod schema per direction.** The server parses client messages at the socket. The plugin parses server messages at the socket. Code past that line trusts the types.

**Glass text has byte and character limits.** The limits live in `packages/protocol` as constants with a `fitToGlass` function. The agent's final tool call is validated against them, so an overlong cause line fails in the agent loop and never reaches the lens.

**The plugin is verified through the simulator's automation API.** `evenhub-simulator --automation-port` serves screenshots, console output and touch input over HTTP. A script drives each screen and saves a 576x288 PNG per state.

**Git.** Each agent works in its own worktree and commits on its own branch. The orchestrator fast-forwards `main` after the phase gate passes. Commits touch only `oncall-hud/`.

## Phases

Phases 0 to 5 need nothing from the operator. The "Needs" column lists what the operator must supply before the phase can reach its gate against real services. Every phase still lands with its fake adapter if the credential is late.

| Id | Phase | Gate | Needs |
| --- | --- | --- | --- |
| P0 | Workspace scaffold: pnpm, TypeScript strict, vitest, biome, `pnpm check`. | `pnpm check` passes on an empty workspace. | |
| P1 | `packages/protocol`: incident union, `transition`, message schemas, glass limits. | Unit tests cover every legal transition and reject every illegal command. | |
| P2 | Server core: Hono, `/ws/hud`, incident store, `GET /api/incidents/active`, signed `POST /webhooks/sentry`, ports with fake adapters, a scripted fake `Fixer`. | Integration test posts a signed webhook and reads `AGENT_PROGRESS`, `INCIDENT_READY`, then `INCIDENT_RESOLVED` after `ACCEPT_FIX`. An unsigned webhook gets 401. | |
| P3 | Sparkline: `number[]` to a 288x144 4-bit greyscale buffer, plus a PNG writer for tests. | Golden-image test. The orchestrator views the PNG. | |
| P4 | Plugin scaffold: Vite, SDK bridge, standby screen, WebSocket client with backoff and hydration, double-tap exit, simulator driver script. | Driver script boots the simulator, saves a standby screenshot, and reads `WS ✓` after the server restarts. | |
| P5 | Plugin screens: diagnosing, cockpit with sparkline, runbook, safety confirm with 2-second hold, undo bar, reject confirm, resolved. | Driver script walks accept, undo and reject against the fake server and saves one screenshot per screen. | |
| P6 | `demo/checkout-api`: Express app, the null-cart crash, a real test suite, Sentry SDK, `pnpm demo:reset`. | The crash endpoint returns 500, the suite passes on the buggy commit, and one added test fails until the guard exists. | GitHub repo, Sentry DSN |
| P7 | Claude remediation agent: clone, tool loop, test run, Draft PR. | Against the real repo, the agent opens a Draft PR whose tests pass, in under 60 seconds, three runs out of three. | Anthropic API key |
| P8 | Accept and reject on GitHub: merge or mark ready, close with a note. | Accept merges the PR. Reject closes it. Running either twice changes nothing the second time. | |
| P9 | Slack and Telegram adapters: triage post, ready ping, resolved and escalated updates. | Messages appear in the real channel, threaded under the first post. | Slack bot token, Telegram bot token |
| P10 | Notion adapter: runbook search, incident log row, post-mortem page. | A run creates one incident row and one post-mortem page with the PR link and MTTR. | Notion token, parent page |
| P11 | Voice tweak: PCM capture in the plugin, transcription, agent revision of the open PR. | A spoken instruction adds a commit to the PR and the fix line changes on the lens. | Deepgram or Groq key |
| P12 | Live Sentry: webhook over a tunnel, error-rate series from the Sentry stats API. | `trigger-crash` produces a real Sentry alert that starts an incident with no manual step. | Sentry auth token, webhook secret |
| P13 | Resilience and packaging: `setLocalStorage` restore, lifecycle events, README, `.ehpk`, demo runbook. | The definition of done, statement 2. | |

P4 and P6 start as soon as P2 lands. They share no files with each other. P7 starts when P6 lands.

## Risks

| Risk | Phase | What the owner watches |
| --- | --- | --- |
| The simulator may not render an image container beside an event-capturing list. | P4 | The driver script screenshot. If it fails, the cockpit uses one text container with a drawn cursor. |
| The agent loop may take longer than the 15 seconds in the spec. | P7 | Wall time per run. Options are a faster model, fewer tool round trips, and a prefetched file. |
| The simulator has no ring. Its events report the right temple as the source. | P5 | The hold gesture is tested through the automation API. The demo labels it as a simulator result. |
| Sentry needs a public URL. | P12 | A cloudflared or ngrok tunnel. The fake webhook script stays as the fallback. |
