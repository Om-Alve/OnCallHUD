# Running

You can run OnCall HUD with fake adapters, drive it through the simulator scenarios, or run the live demo. The ports each part uses are listed at the end. If you haven't installed and configured it yet, start with [Setup](setup.md).

Run every command from the repository's root, the directory that holds `package.json`.

## Fake mode with no credentials

With only `SENTRY_WEBHOOK_SECRET` and `OWNER_SECRET` set, every adapter is a fake. You get a scripted agent, a fake repository with its own branches and PRs, and a fake transcriber that always hears the same sentence (`FAKE_TRANSCRIPT`, see [Setup](setup.md#deepgram)).

The fake agent tells one story per service (`apps/server/src/fakes.ts`). In `checkout-api` it finds the empty cart, in `inventory-api` it finds a negative quantity, and any other service gets the checkout story. Each story has its own cause, fix, diff, blamed commit, test counts, runbook and error rate.

| Variable | What it does |
| --- | --- |
| `FAKE_AGENT_STEP_MS` | How long each step of the fake agent takes, and each fake revert or re-test. Default 1500. |
| `FAKE_RETEST_MS` | How long a fake re-test takes, if you want it to differ from `FAKE_AGENT_STEP_MS`. |

The fake repository keeps its `main`, branches, PR heads and PR numbers in `state.fake-github.json`, beside the state file. If you restart in fake mode, the restored proposals stand as they were and new PRs carry on the numbering, the way they would on GitHub.

```
pnpm check                    # typecheck, lint and tests; no network
pnpm dev:server               # the server on 8787 with fake adapters
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

`pnpm check` includes a test that posts a signed webhook and follows the incident to `resolved` over a real WebSocket (`apps/server/src/server.test.ts`). It writes the phases, the Slack texts, the merge and the final board to `artifacts/server/crash-to-resolved.json`, and the bytes are the same on every run.

### The plugin in the simulator

To run the plugin against that server in the simulator:

1. Run `pnpm dev:plugin`.
2. Open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`.
3. The first launch shows a pairing code. Approve it as described in [Pairing the glasses](setup.md#pairing-the-glasses).

## Simulator scenarios

The simulator scenarios start their own processes and don't need credentials. The exceptions are `sim:live`, `sim:live-board` and `sim:live-repos`, which run against a live stack.

### How a scenario pairs

Each run starts a fresh hub or server, and the plugin pairs with it the way glasses do. The plugin shows a code and the rig approves it, either through the scripted hub, which issues codes and tokens like the server does, or with a fresh `OWNER_SECRET` through the owner routes of a real server. The rig holds a device token of its own for its `/api` calls.

After approving, the rig waits 2 s, because the WebView writes `localStorage` to disk a moment after the plugin stores its token. Then it relaunches the simulator, so the scenario starts from a stored token. The plugin's build has no way to skip pairing.

Like the server, the scripted hub refuses a socket or `/api` request without a token it issued. If an earlier run left a token in the WebView, the hub refuses that token before pairing. Each scenario ends by checking that nothing was refused after pairing.

### Rig settings

| Variable | What it does |
| --- | --- |
| `SIM_HUB_PORT` | The scripted hub's port. Default 8795. Set it if something else is using that port (`apps/plugin/sim/rig.ts`). |
| `SIM_AUDIO_DEVICE` | The microphone the simulator records from. Without it, the rig passes the Mac's built-in microphone (`coreaudio:BuiltInMicrophoneDevice`) if the simulator lists it (`apps/plugin/sim/rig.ts`). |

### Screenshots

The scenarios write their screenshots to `artifacts/sim/`. That directory is git-ignored, so a fresh clone has none until you run a scenario. They're transparent PNGs with green ink, so view them on a black background.

### The scenarios

Run each one as `pnpm <script>`.

| Script | Checks |
| --- | --- |
| `sim:standby` | Standby from an empty `BOARD`: its one line, the dark lens a few seconds later, the line again and `SYNC` on tap, offline and reconnect, a hydrate over HTTP with the token when the system panel opens, exit on double tap |
| `sim:screens` | Every screen against a scripted hub that speaks the board protocol (see below) |
| `sim:e2e` | Two runs against the real server with fake adapters, each with its own state file (see below). Screenshots `e2e-*.png` and `board-*.png` |
| `sim:e2e-board` | The second run of `sim:e2e` on its own |
| `sim:restore` | Kills and relaunches the simulator with the hub down, checks the saved inbox of two incidents, opens a saved cockpit, and checks that a hold sends nothing until the hub is back |
| `sim:build` | The standby checks against a production build served by `vite preview`, paired through the hub |
| `sim:pair` | The pairing flow against the real server with fake adapters and a fresh devices file (see below). Screenshots `pair-*.png` |
| `sim:setup` | The published build, which holds no server address (see below). Screenshots `setup-*.png` |
| `sim:live` | The live run on the lens against a stack that's already running. See [sim:live](#simlive) |
| `sim:live-board` | Two live incidents on the lens, a re-test, errors after a merge and the rollback, against a running stack with `MAX_AGENTS=1`. See [sim:live-board](#simlive-board) |
| `sim:live-repos` | Two live incidents on two repositories, each fixed and merged on its own, against a running stack. See [sim:live-repos](#simlive-repos) |

#### sim:screens

`sim:screens` checks every screen against a scripted hub that speaks the board protocol:

- A second alert arriving mid-hold changes only the title count, and the hold still sends one `ACCEPT`.
- The cockpit with a fix and a revert, accepting the revert.
- The undo window.
- A re-testing fix refused with the protocol's reason, and a re-test mid-hold closing the accept screen.
- The inbox with two and with seven incidents, switching cockpits, and the queued cockpit.
- Watching, regressed, the rollback accepted with the same hold, and the keep confirm.
- The resolved, escalated, rolled-back and failed cockpits.
- Rejecting both PRs, voice and the PR screen.

#### sim:e2e and sim:e2e-board

`sim:e2e` makes two runs against the real server with fake adapters, each with its own state file. The first run follows one incident:

1. `trigger-crash` through to the cockpit with a fix and a revert.
2. A voice tweak: the lens shows the transcript, and a tap sends it to revise the fix.
3. The accept, the merge and a short watch (`WATCH_MS=6000`) to resolved, then back to standby.

The second run, which you can also run on its own with `pnpm sim:e2e-board`, uses one agent:

1. Two crashes. The second is queued, and its cockpit says why.
2. A third alert joins the first incident and changes only the count in its title.
3. The inbox shows both, in order.
4. The first one's fix is accepted.
5. That merge makes the other one re-test. Its accept is refused on the lens with the reason, and then it can be accepted again.
6. The first one's errors come back after the grace period. It moves to the top of the inbox, with its rollback tested.

#### sim:pair

`sim:pair` runs the real server with fake adapters and a fresh devices file. It checks the pairing code on the lens, its approval with `pnpm --filter @oncall-hud/server pair`, standby, and that `devices list` shows the glasses connected. Then it accepts a fix and checks that the merged change names the glasses, and that a relaunch reconnects without pairing. Last, it runs `devices revoke`, which sends the lens back to pairing with the reason, and checks that a relaunch after the revoke shows only the pairing screen.

#### sim:setup

`sim:setup` serves the published build, the one `pnpm plugin:pack` packs without `VITE_SERVER_URL`. It checks that with no server the lens shows the setup screen and the hub hears nothing, that an entered address leads to pairing and the board, that a relaunch reconnects without pairing, and that forgetting the server returns to the setup screen. It also saves screenshots of the plugin's page on the phone.

The simulator's automation can't type into the phone page. So the scenario gives the address in the page's link, as `#server=<address>`, which the plugin takes as typed. An empty `#server=` forgets the saved server. The form's own submit and the **Change server** button are covered by unit tests only (`apps/plugin/src/phone.test.ts`).

## Live demo

```
pnpm demo:reset     # resets both demo repos, closes PRs, resolves Sentry issues
pnpm demo:up        # demo apps on 8781 and 8782, server on 8787 with the real adapters, cloudflared tunnel
pnpm demo:down      # from another terminal: stops the stack
pnpm demo:crash [--crash checkout|cart-quantity|currency|inventory] [--server <url>]   # crashes a demo app through the server
pnpm demo:restart-server [--down <s>] [--kill]                      # restarts only the server, as a deploy or crash would
```

### demo:up

`pnpm demo:up` brings the stack up in order, waiting for each part before it starts the next:

1. It runs `npm ci` in `demo/checkout-api` and `demo/inventory-api` if their dependencies are missing.
2. It starts the two demo apps, then the server.
3. It opens the tunnel, points the Sentry webhook at it, and waits until the server answers through it.

You'll see each process's output with a prefix. Once everything is up, it prints which adapters are in use and the command to trigger a crash. Ctrl-C stops the whole stack, and so does any one process exiting on its own. Pass `--no-tunnel` to leave the tunnel out.

### The crash

`POST /api/demo/trigger-crash` on the server crashes the demo app when `DEMO_APP_URL` is set, which `demo:up` does for you. `pnpm demo:crash` calls that route as a device, pairing itself with `OWNER_SECRET`, and `--server <url>` points it at another server.

The demo app is never redeployed, so a merged fix changes `main` on GitHub but not the running app. The watch after a merge only sees errors if you trigger the crash again, and then it sees them as a fix that didn't hold.

### demo:restart-server

`demo:restart-server` stops only the server. With `--kill` it stops it with SIGKILL, so the server can't clean up. It waits `--down` seconds, 5 by default, then starts the server again with the environment it had and waits until it listens. `demo:up` and the rest of the stack stay up the whole time.

### The control panel

`pnpm demo:control` serves a control panel on `http://127.0.0.1:8790`. From it you can start the same stack, plus the plugin's Vite server on 5193 and the simulator. You can also trigger the crash, reset the demo after confirming, open the simulator again and stop the stack. The panel shows each process, the open incident, the seconds since the crash with the time each phase began, and each process's log.

The plugin it opens in the simulator pairs against that server on its first launch. Approve the code on the lens with `pair` or `/owner`. The simulator keeps the token across relaunches.

If an incident is still open, Reset restarts the server and clears the open incidents from the state file while it's down. If it didn't, the open incident would count the next crash as one more event of the same issue.

The panel only listens on 127.0.0.1, and only answers requests whose `Host` is `127.0.0.1:8790` or `localhost:8790`. It also refuses any `POST` without the `X-Demo-Control: 1` header. A page on another site can't send that header without a preflight, and the panel never answers one.

### The stack under pm2

[pm2](https://pm2.keymetrics.io/) runs the stack. `apps/server/ecosystem.config.cjs` defines its five members, which start in this order: the demo apps (one member runs both), the server, the tunnel, the plugin's Vite server and the simulator. `demo:up`, `demo:down`, `demo:restart-server` and the panel all drive pm2 through one module, `apps/server/scripts/demo-stack.ts`.

The stack runs a pm2 daemon of its own, with its home in `.data/pm2`. Set `DEMO_PM2_HOME` to use another home. A pm2 you run for other work isn't touched.

Each member's output goes to `.data/demo-logs/<name>.log`, and a new stack starts with empty logs.

#### When a member is ready

pm2 starts a member and waits for it to say `ready` before it starts the next one. The demo apps, the server and the plugin's Vite server say it once they listen, and the tunnel once the server answers through it. The simulator never says it, and counts as running once its process has started.

The start fails if a member exits before it's ready, or isn't ready within the `listen_timeout` set in the config. That's 60 s for most members, 90 s for the tunnel and 15 s for the plugin. When the stack fails to start, it's stopped, and the error names the member's log. Until a member is ready, the panel shows it as starting.

#### Stopping

Stopping the stack stops the daemon, and the daemon stops every member. So the panel shows a stack that `demo:up` started and can stop it, and `demo:down` stops a stack the panel started. When `demo:down` or the panel stops a stack that `demo:up` started, `demo:up` says so and exits. When you stop the panel, it stops the stack too, unless `demo:up` started that stack.

#### pm2's own commands

pm2's commands work on the stack if you point `PM2_HOME` at its home:

```
PM2_HOME=$PWD/.data/pm2 pnpm --filter @oncall-hud/server exec pm2 ls
```

## sim:live

With the stack up, `pnpm sim:live` drives the real plugin in the simulator against it. `--server <url>` names the server, and defaults to `http://localhost:8787`.

The only setting it reads is `OWNER_SECRET`, from `.env` or the environment. It uses it to pair the glasses in the simulator as `Sim G2` and itself as `sim:live rig`, and it revokes the devices an earlier run paired under those names. It never starts, stops or resets the stack.

### The steps

Each step is checked with a screenshot in `artifacts/sim/live-<run>-<step>.png` and the seconds since the trigger:

1. Standby shows the live server's status.
2. After `POST /api/demo/trigger-crash`, the lens reaches diagnosing and then the cockpit, with a real PR number and a sparkline. Both have to happen within one deadline counted from the trigger. It's 60 s, and `--cockpit-deadline <seconds>` changes it. A late cockpit fails the run with the seconds that had passed. The sparkline's box must have more lit pixels than a bare baseline, and fewer than half its area.
3. A voice tweak. The rig synthesizes the sentence with macOS `say` and sends it as a `VOICE_TWEAK` itself, because the simulator records from the Mac's microphone, which hears no speech in an automated run. It then confirms the transcript the server answers with, as a tap on the lens's review screen does. The lens shows revising with the transcript, then the cockpit with a changed fix line.
4. The accept screen, the PR screen and one page down, and back.
5. A 2.3 s hold, the undo window, resolved, and a tap back to standby.

### Flags

| Flag | What it does |
| --- | --- |
| `--server <url>` | The server to drive. Default `http://localhost:8787`. |
| `--reject` | Stops after step 2, rejects on the lens and expects the escalated screen. |
| `--skip-voice` | Leaves out step 3. |
| `--accept-revert` | Waits for the revert to be tested, accepts it in steps 4 and 5 instead of the fix, and checks that the server merged the revert. |
| `--restart` | After step 2, waits until nothing is being prepared and says `Restart the server now`. That's when you run `pnpm demo:restart-server`. It waits for the server to stop and answer again, then checks that the lens shows the same cockpit online and that the board holds the same incident with the same PRs at the same heads. |
| `--cockpit-deadline <seconds>` | Changes the step 2 deadline. |

### What it prints

Each step prints the seconds since the trigger. Step 2 also prints when the server opened the incident, step 3 the seconds from the speech to the changed fix line, and step 5 the seconds from releasing the hold to the server's merge.

## sim:live-board

Start the stack with `MAX_AGENTS=1`, then run:

```
pnpm sim:live-board [--grace <seconds>] [--server <url>]
```

`--server` defaults to `http://localhost:8787`. `--grace` is the server's `WATCH_GRACE_MS` in seconds, 60 by default.

It pairs through the same rig, the same way as `sim:live`, and its screenshots are `artifacts/sim/live-board-<run>-<step>.png`. Then it runs two incidents on the lens:

1. The checkout crash and the quantity crash, back to back. The second waits for the agent, and its queued cockpit names the first.
2. Both are diagnosed and in the inbox.
3. The first one's fix is accepted and merged.
4. The other's fix re-tests, and its accept is refused on the lens with the reason. Once it's re-tested on the new `main`, it's accepted. The run checks that `testedOn` is the merge and that the head moved.
5. Once `--grace` has passed since its merge, the first one's crash comes again. The incident regresses, its rollback is tested and accepted with the hold, and the lens shows the rolled-back cockpit.
6. The second one's watch passes.

Use a `WATCH_MS` long enough for the second merge to happen inside the first one's watch, such as 300000.

If a step fails, it exits non-zero with that step's message. It ends with one summary line that has the PR URL.

Run `pnpm demo:reset` between runs, because each run opens a real incident, which posts to Slack.

Typical timings are in [Architecture](architecture.md#timings).

## sim:live-repos

The live demo has two services, each with its own Sentry project and its own repository: `checkout-api` and `inventory-api`. `GITHUB_REPO` names both repositories, with `inventory-api=` before the second ([setup](setup.md#more-than-one-repository)), and `SENTRY_DSN` holds both DSNs. With the stack up, run:

```
pnpm sim:live-repos [--server <url>]
```

It pairs through the same rig as `sim:live`, and its screenshots are `artifacts/sim/live-repos-<run>-<step>.png`. Then it runs one incident on each repository:

1. The checkout crash and the inventory crash, back to back. Each opens an incident on its service's repository.
2. Both are diagnosed, each by an agent in its own repository, and each PR is on its incident's repository.
3. The inventory fix is accepted on the lens and merged on `inventory-api`'s repository.
4. The checkout fix is still the tested one, on the same `main` as before. A merge on another repository doesn't re-test it.
5. The checkout fix is accepted and merged on `checkout-api`'s repository.
6. Both watches pass.

Run `pnpm demo:reset` between runs. It resets both repositories and both Sentry projects.

## Ports in use

| Port | What | Variable |
| --- | --- | --- |
| 8787 | The OnCall HUD server | `PORT` |
| 5183 | The plugin's Vite server | |
| 8781, 8782 | The demo apps, `checkout-api` and `inventory-api` | `DEMO_APP_PORT`, as one port or as both with a comma between them |
| 9911 | Simulator automation API in the scenario scripts | |
| 8795 | The scripted hub in `sim:standby`, `sim:screens`, `sim:restore` and `sim:build` | `SIM_HUB_PORT` |
| 8796 | The real server with fake adapters in `sim:e2e`'s single-incident run | |
| 8798 | The real server with fake adapters in `sim:e2e`'s board run (`sim:e2e-board`) | |
| 8799 | The real server with fake adapters in `sim:pair` | |
| 8790 | The demo control panel | `DEMO_CONTROL_PORT` |
| 5193 | The plugin's Vite server when the control panel starts it | `DEMO_PLUGIN_PORT` |
| 8797 | The local page of `github:app-setup` while it runs | `--port` |
