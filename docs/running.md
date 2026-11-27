# Running

This page covers running OnCall HUD with fake adapters, the simulator scenarios, the live demo and the ports each part uses. For an overview of the project, see the [README](../README.md). To install and configure it first, see [Setup](setup.md).

Run every command from the repository's root, the directory that holds `package.json`.

## Fake mode with no credentials

With only `SENTRY_WEBHOOK_SECRET` and `OWNER_SECRET` set, every adapter is its fake:

- a scripted agent;
- a fake repository with its branches and PRs;
- a fake transcriber that always hears one sentence (`FAKE_TRANSCRIPT`; see [Setup](setup.md#deepgram)).

The fake agent tells one story per service (`apps/server/src/fakes.ts`):

- In `checkout-api` it finds the empty cart.
- In `inventory-api` it finds a negative quantity.
- Any other service gets the checkout story.

Each story has its own cause, fix, diff, blamed commit, test counts, runbook and error rate.

| Variable | What it does |
| --- | --- |
| `FAKE_AGENT_STEP_MS` | How long each step of the fake agent takes, and each fake revert or re-test. Default 1500. |
| `FAKE_RETEST_MS` | How long a fake re-test takes, when it should differ from `FAKE_AGENT_STEP_MS`. |

The fake repository keeps its `main`, branches, PR heads and PR numbers beside the state file, as `state.fake-github.json`. So after a restart in fake mode, the restored proposals stand as they were, and new PRs continue the numbering, as with GitHub.

```
pnpm check                    # typecheck, lint and tests; no network
pnpm dev:server               # the server on 8787 with fake adapters
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

`pnpm check` includes a test that posts a signed webhook and follows the incident to `resolved` over a real WebSocket (`apps/server/src/server.test.ts`). It writes the phases, the Slack texts, the merge and the final board to `artifacts/server/crash-to-resolved.json`, the same bytes on every run.

### The plugin in the simulator

To run the plugin against that server in the simulator:

1. Run `pnpm dev:plugin`.
2. Open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`.
3. The first launch shows a pairing code. Approve it as in [Pairing the glasses](setup.md#pairing-the-glasses).

## Simulator scenarios

The simulator scenarios start their own processes and need no credentials, except `sim:live` and `sim:live-board`, which run against a live stack.

### How a scenario pairs

Each run starts a fresh hub or server. The plugin pairs with it the way glasses do: it shows a code, and the rig approves it. The rig approves it in one of two ways:

- through the scripted hub, which issues codes and tokens like the server;
- with a fresh `OWNER_SECRET`, through the owner routes of a real server.

The rig holds a device token of its own for its `/api` calls.

The rig then waits 2 s, because the WebView writes `localStorage` to disk a moment after the plugin stores its token. It relaunches the simulator, so the scenario starts from a stored token. The plugin's build has no way to skip pairing.

The scripted hub refuses a socket or `/api` request without a token it issued, like the server. If an earlier run left a token in the WebView, the hub refuses that token before pairing. Each scenario ends by checking that nothing was refused after pairing.

### Rig settings

| Variable | What it does |
| --- | --- |
| `SIM_HUB_PORT` | The scripted hub's port. Default 8795. Set it if something else holds that port (`apps/plugin/sim/rig.ts`). |
| `SIM_AUDIO_DEVICE` | The microphone the simulator records from. Without it, the rig passes the Mac's built-in microphone (`coreaudio:BuiltInMicrophoneDevice`) when the simulator lists it (`apps/plugin/sim/rig.ts`). |

### Screenshots

The scenarios write their screenshots to `artifacts/sim/`. That directory is git-ignored, so a clone has none until a scenario runs. View them on a black background; see [Limits](limits.md#simulator-limits).

### The scenarios

Run each one as `pnpm <script>`.

| Script | Checks |
| --- | --- |
| `sim:standby` | Standby from an empty `BOARD`, `SYNC` on tap, offline and reconnect, a hydrate over HTTP with the token when the system panel opens, exit on double tap |
| `sim:screens` | Every screen against a scripted hub that speaks the board protocol (see below) |
| `sim:e2e` | Two runs against the real server with fake adapters, each with its own state file (see below). Screenshots `e2e-*.png` and `board-*.png` |
| `sim:e2e-board` | The second run of `sim:e2e` alone |
| `sim:restore` | Kills and relaunches the simulator with the hub down, checks the saved inbox of two incidents, opens a saved cockpit, and checks that a hold sends nothing until the hub is back |
| `sim:build` | The standby checks against a production build served by `vite preview`, paired through the hub |
| `sim:pair` | The pairing flow against the real server with fake adapters and a fresh devices file (see below). Screenshots `pair-*.png` |
| `sim:live` | The live run on the lens against a stack that is already running; see [sim:live](#simlive) |
| `sim:live-board` | Two live incidents on the lens, a re-test, errors after a merge and the rollback, against a running stack with `MAX_AGENTS=1`; see [sim:live-board](#simlive-board) |

#### sim:screens

`sim:screens` checks every screen against a scripted hub that speaks the board protocol:

- A second alert arriving mid-hold changes only the title count, and the hold still sends one `ACCEPT`.
- The cockpit with a fix and a revert, accepting the revert.
- The undo window.
- A re-testing fix refused with the protocol's reason, and a re-test mid-hold closing the accept screen.
- The inbox with two and with seven incidents, switching cockpits, the queued cockpit.
- Watching, regressed, the rollback accepted with the same hold, the keep confirm.
- The resolved, escalated, rolled-back and failed cockpits.
- Reject of both PRs, the runbook, voice and the PR screen.

#### sim:e2e and sim:e2e-board

`sim:e2e` makes two runs against the real server with fake adapters, each with its own state file.

The first run follows one incident:

1. `trigger-crash` to the cockpit with a fix and a revert.
2. A voice tweak that revises the fix.
3. The accept, the merge and a short watch (`WATCH_MS=6000`) to resolved, and back to standby.

The second run is also `pnpm sim:e2e-board` alone. With one agent:

1. Two crashes. The second is queued and its cockpit says why.
2. A third alert joins the first incident and changes only its title's count.
3. The inbox shows both, in order.
4. The first one's fix is accepted.
5. The other re-tests because of that merge. Its accept is refused on the lens with the reason, then it is acceptable again.
6. The first one's errors come back after the grace period. It leads the inbox, with its rollback tested.

#### sim:pair

`sim:pair` runs the real server with fake adapters and a fresh devices file. It checks:

- the pairing code on the lens;
- its approval with `pnpm --filter @oncall-hud/server pair`;
- standby;
- `devices list` showing the glasses connected;
- an accepted fix whose merged change names the glasses;
- a relaunch that reconnects without pairing;
- `devices revoke`, which sends the lens back to pairing with the reason;
- after the revoke, a relaunch that shows only the pairing screen.

## Live demo

```
pnpm demo:reset     # resets the repo, closes PRs, resolves Sentry issues
pnpm demo:up        # demo app on 8781, server on 8787 with the real adapters, cloudflared tunnel
pnpm demo:down      # from another terminal: stops the stack
pnpm demo:crash [--crash checkout|cart-quantity] [--server <url>]   # crashes the demo app through the server
pnpm demo:restart-server [--down <s>] [--kill]                      # restarts only the server, as a deploy or crash would
```

### demo:up

`pnpm demo:up` does these steps:

1. It runs `npm ci` in `demo/checkout-api` when its dependencies are missing.
2. It starts the demo app and waits until it listens.
3. It starts the server and waits until it listens.
4. It opens the tunnel and points the Sentry webhook at it.
5. It waits until the server answers through the tunnel.

It prints each member's output with a prefix, then the adapters in use and the crash command. It stops the stack on Ctrl-C, or when a member exits by itself.

`--no-tunnel` leaves the tunnel out.

### The crash

`POST /api/demo/trigger-crash` on the server crashes the demo app when `DEMO_APP_URL` is set, which `demo:up` does.

`pnpm demo:crash` calls it as a device it pairs with `OWNER_SECRET`. `--server <url>` points it at another server.

The demo app is never redeployed. A merged fix changes `main` on GitHub, not the running app. So the watch after a merge sees errors only if the crash is triggered again, and then it sees them as a fix that did not hold.

### demo:restart-server

`demo:restart-server` stops the server alone. With `--kill` it stops it by SIGKILL, so the server cannot clean up.

It waits `--down` seconds, 5 by default. It then starts the server again with the environment the server had, and waits until it listens.

`demo:up` and the other members stay up.

### The control panel

`pnpm demo:control` serves a control panel on `http://127.0.0.1:8790`.

The panel does these things:

- It starts the same stack, plus the plugin's Vite server on 5193 and the simulator.
- It triggers the crash.
- It resets the demo after a confirmation.
- It opens the simulator again.
- It stops the stack.

It shows each process, the open incident, the seconds since the crash with the time each phase began, and each process's log.

The plugin it opens in the simulator pairs on its first launch against that server. Approve the code on the lens with `pair` or `/owner`. The simulator keeps the token across relaunches.

Reset restarts the server only when an incident is still open. While the server is down, reset clears the open incidents from the state file. Otherwise an open incident would count the next crash as one more event of its issue.

The panel guards itself in three ways:

- It listens only on 127.0.0.1.
- It answers only requests whose `Host` is `127.0.0.1:8790` or `localhost:8790`.
- It refuses a `POST` without the `X-Demo-Control: 1` header. A page on another site cannot send that header without a preflight, which the panel never answers.

### The stack under pm2

[pm2](https://pm2.keymetrics.io/) runs the stack. `apps/server/ecosystem.config.cjs` defines the five members in the order they start:

1. the demo app;
2. the server;
3. the tunnel;
4. the plugin's Vite server;
5. the simulator.

`demo:up`, `demo:down`, `demo:restart-server` and the panel drive pm2 through one module, `apps/server/scripts/demo-stack.ts`.

The stack has a pm2 daemon of its own, with its home in `.data/pm2`. `DEMO_PM2_HOME` names another home. A pm2 that you run for other work is not touched.

Each member's output is in `.data/demo-logs/<name>.log`. A new stack starts with empty logs.

#### When a member is ready

pm2 starts a member and waits until the member tells it `ready`. Only then does the next member start:

- The demo app, the server and the plugin's Vite server say it when they listen.
- The tunnel says it when the server answers through the tunnel.
- The simulator does not say it. It counts as running when its process has started.

The start fails when a member exits before it is ready. It also fails when a member is not ready within its `listen_timeout` in the config: 60 s, 90 s for the tunnel and 15 s for the plugin. A failed start of the stack stops the stack, and the error names the member's log.

The panel shows a member as starting until it is ready.

#### Stopping

Stopping the stack stops the daemon, and the daemon stops every member.

So the panel shows a stack that `demo:up` started and can stop it, and `demo:down` stops a stack the panel started.

When `demo:down` or the panel stops a stack that `demo:up` started, `demo:up` says so and exits.

When you stop the panel, it stops the stack too, unless `demo:up` started that stack.

#### pm2's own commands

pm2's commands work on the stack when `PM2_HOME` names its home:

```
PM2_HOME=$PWD/.data/pm2 pnpm --filter @oncall-hud/server exec pm2 ls
```

## sim:live

With the stack up, `pnpm sim:live` drives the real plugin in the simulator against it. `--server <url>` names the server. The default is `http://localhost:8787`.

It reads only `OWNER_SECRET`, from `.env` or the environment. With it, it pairs the glasses in the simulator as `Sim G2` and itself as `sim:live rig`. It revokes the devices an earlier run paired under those names.

It never starts, stops or resets the stack.

### The steps

It checks each step with a screenshot in `artifacts/sim/live-<run>-<step>.png`, and the seconds since the trigger:

1. Standby shows the live server's status.
2. After `POST /api/demo/trigger-crash`, the lens reaches diagnosing and then the cockpit, with a real PR number and a sparkline. Both must happen within one deadline counted from the trigger. The deadline is 60 s, the definition of done of an earlier build plan, since deleted. `--cockpit-deadline <seconds>` changes it. A late cockpit fails the run with the seconds that had passed. The sparkline's box must have more lit pixels than a bare baseline and fewer than half its area.
3. A voice tweak. The rig synthesizes the sentence with macOS `say` and sends it as a `VOICE_TWEAK` itself. It does so because the simulator records from the Mac's microphone, which hears no speech in an automated run. The lens shows revising with the transcript, and then the cockpit with a changed fix line.
4. The accept screen, the PR screen and one page down, and back.
5. A 2.3 s hold, the undo window, resolved, and a tap back to standby.

### Flags

| Flag | What it does |
| --- | --- |
| `--server <url>` | The server to drive. Default `http://localhost:8787`. |
| `--reject` | Stops after step 2, rejects on the lens and expects the escalated screen. |
| `--skip-voice` | Leaves out step 3. |
| `--accept-revert` | Waits for the revert to be tested, accepts it in steps 4 and 5 instead of the fix, and checks that the server merged the revert. |
| `--restart` | After step 2, waits until nothing is being prepared and says `Restart the server now`. Run `pnpm demo:restart-server` then. It waits for the server to stop and answer again. It checks that the lens shows the same cockpit online, and that the board holds the same incident with the same PRs at the same heads. |
| `--cockpit-deadline <seconds>` | Changes the step 2 deadline. |

### What it prints

Each step prints the seconds since the trigger. In addition:

- Step 2 prints when the server opened the incident.
- Step 3 prints the seconds from the speech to the changed fix line.
- Step 5 prints the seconds from the release of the hold to the server's merge.

## sim:live-board

Start the stack with `MAX_AGENTS=1`. Then run:

```
pnpm sim:live-board [--grace <seconds>] [--server <url>]
```

`--server` defaults to `http://localhost:8787`. `--grace` is the server's `WATCH_GRACE_MS` in seconds, default 60.

It pairs the same way as `sim:live`, through the same rig. Its screenshots are `artifacts/sim/live-board-<run>-<step>.png`.

It runs two incidents on the lens:

1. The checkout crash and the quantity crash, back to back. The second waits for the agent, and its queued cockpit names the first.
2. Both are diagnosed and on the inbox.
3. The first one's fix is accepted and merged.
4. The other's fix re-tests. Its accept is refused on the lens with the reason. It is re-tested on the new `main` and accepted. The run checks that `testedOn` is the merge and that the head moved.
5. The first one's crash comes again once `--grace` has passed since its merge. The incident regresses, its rollback is tested and accepted with the hold, and the lens shows the rolled-back cockpit.
6. The second one's watch passes.

Use a `WATCH_MS` long enough for the second merge to happen inside the first one's watch, such as 300000.

It exits non-zero with the failed step's message. It ends with one summary line with the PR URL.

Run `pnpm demo:reset` between runs. Each run opens a real incident, which posts to Slack.

The numbers these runs measured are in [Measured numbers](measured-numbers.md).

## Ports in use

| Port | What | Variable |
| --- | --- | --- |
| 8787 | The OnCall HUD server | `PORT` |
| 5183 | The plugin's Vite server | |
| 8781 | The demo app | `DEMO_APP_PORT` |
| 9911 | Simulator automation API in the scenario scripts | |
| 8795 | The scripted hub in `sim:standby`, `sim:screens`, `sim:restore` and `sim:build` | `SIM_HUB_PORT` |
| 8796 | The real server with fake adapters in `sim:e2e`'s single-incident run | |
| 8798 | The real server with fake adapters in `sim:e2e`'s board run (`sim:e2e-board`) | |
| 8799 | The real server with fake adapters in `sim:pair` | |
| 8790 | The demo control panel | `DEMO_CONTROL_PORT` |
| 5193 | The plugin's Vite server when the control panel starts it | `DEMO_PLUGIN_PORT` |
| 8797 | The local page of `github:app-setup` while it runs | `--port` |
