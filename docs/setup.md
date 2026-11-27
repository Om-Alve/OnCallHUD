# Setup

This page covers installing OnCall HUD, configuring its environment, setting up the live services, pairing the glasses and packaging the plugin. For an overview of the project, see the [README](../README.md). To run the server, the simulator scenarios and the live demo once set up, see [Running](running.md).

## Prerequisites

- Node 22.19 or later, which Pi Durable, the agent's harness, needs. The demo app in `demo/checkout-api` needs Node 22.18 or later, because it runs its TypeScript sources directly (`demo/checkout-api/package.json`, `engines`).
- pnpm 11.24.0.
- git and npm.

The live demo also needs:

- `cloudflared` for the tunnel;
- the `sentry` CLI logged in as an owner of the organization, or `SENTRY_OWNER_TOKEN`, for `sentry:setup`.

Run every command from the repository's root, the directory that holds `package.json`.

## First run

1. Install the dependencies:

   ```
   pnpm install
   (cd demo/checkout-api && npm ci)   # the demo app's dependencies; needs the network
   ```

2. Copy the example environment:

   ```
   cp .env.example .env
   ```

3. Set `OWNER_SECRET` in `.env`. The server refuses to start without it. Generate it with:

   ```
   openssl rand -hex 32
   ```

   It must be 32 to 256 letters, digits, `-` or `_` (`apps/server/src/config.ts`).

The copied `.env` then starts the server in fake mode. `SENTRY_WEBHOOK_SECRET` ships as `change-me`, which works in fake mode, and every credential group ships blank. To run the server, see [Fake mode in Running](running.md#fake-mode-with-no-credentials).

### The demo stack test

Without the demo app's dependencies, `pnpm check` skips the demo stack test (`apps/server/src/demo-stack.test.ts`). It skips because installing them needs the network, and the check must not.

Vitest prints the test as skipped, and the file warns `SKIPPED demo stack`. Check the count before trusting a pass.

## Environment variables

`.env.example` describes every variable the server reads.

The credential groups are all-or-nothing. Set every variable of a group or none of them. A group with only some variables set stops the server with the names of the missing ones. An empty value counts as unset.

### Server

| Variable | What it does |
| --- | --- |
| `PORT` | The server's HTTP and WebSocket port. Default 8787. |
| `SENTRY_WEBHOOK_SECRET` | Signs `POST /webhooks/sentry`. Required even in fake mode, where any value works. |
| `OWNER_SECRET` | Required. Approves and revokes glasses; see [Pairing the glasses](#pairing-the-glasses). Generate it with `openssl rand -hex 32`. |
| `DEVICES_FILE` | The paired glasses. Default `devices.json` beside the state file. |
| `SERVICES` | Comma-separated services shown on the glasses' standby screen. Default `checkout-api,auth-api,worker`. |
| `STATE_FILE` | The state file. Default `.data/state.json`. |
| `MAX_AGENTS` | At most this many agents diagnose at once. Default 2, at least 1. |
| `WATCH_MS` | How long the server watches the incident's errors after a merge. Default 300000 (5 minutes). |
| `WATCH_GRACE_MS` | Errors in the first part of the watch that do not count. Default 60000 (1 minute). Must be less than `WATCH_MS`. |

### The state file

The server keeps this in `.data/state.json`, or in `STATE_FILE`:

- the open incidents, with their root cause and Slack thread;
- the ten latest closed incidents;
- the closed incidents' Sentry issues;
- every branch the workshop pushed;
- the next incident number.

The server rewrites the file after every change. So a restart picks the open incidents up again. It continues each incident's Slack thread and the numbering, instead of starting again at INC-204. It also names the closed incident a repeat came from.

After a restart:

- A diagnosis that was running starts over.
- A voice tweak in progress is dropped with a note on the cockpit, unless it had already been pushed. Then it is on the cockpit.
- An accept in its undo window must be made again.

The current file format is version 3 (`apps/server/src/state.ts`). The server reads older files too (`packages/protocol/src/persist.ts`, `parsePersistedState`):

- A version 2 file keeps its counter and its open incidents.
- A version 1 file keeps only its counter.

The file belongs to one checkout. Another checkout starts at INC-204.

### GitHub

| Variable | What it does |
| --- | --- |
| `GITHUB_REPO` | owner/name of the demo repository. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_APP_INSTALLATION_ID` | The GitHub App group. `github:app-setup` writes them; see [GitHub App](#github-app). |
| `GITHUB_TOKEN` | A personal token with contents and pull request write access, instead of the App. |
| `GITHUB_APP_WEBHOOK_SECRET` | Written by `github:app-setup`. The server receives no GitHub webhooks yet and does not read it. |
| `ACCEPT_MODE` | `merge` or `ready`. Default `merge`. |

Set `GITHUB_REPO` with either the App group or `GITHUB_TOKEN`. The App wins when both are set. A half-filled App group stops the server with the names of the missing variables.

### Claude

| Variable | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | The Claude group: both or neither. |
| `ANTHROPIC_BASE_URL` | Optional. |
| `ANTHROPIC_EFFORT` | Optional. `low`, `medium` or `high`. Default `medium`. |
| `FIXER_MAX_TURNS` | The agent's turn limit for one run. Default 80. |
| `FIXER_BUDGET_MS` | The agent's time budget for one run. Default 900000 (15 minutes). |

The agent also needs the GitHub group.

### Slack

| Variable | What it does |
| --- | --- |
| `SLACK_BOT_TOKEN` | A bot token with the scopes `chat:write` and `chat:write.public`. |
| `SLACK_INCIDENTS_CHANNEL`, `SLACK_STATUS_CHANNEL` | The channel ids for incident threads and status updates. |
| `ONCALL_HANDLE`, `BACKUP_HANDLE` | The names the messages mention. |

### Notion

| Variable | What it does |
| --- | --- |
| `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` | The integration's token and the id of a page shared with the integration. |

### Sentry

| Variable | What it does |
| --- | --- |
| `SENTRY_ORG`, `SENTRY_PROJECT` | The organization and project. |
| `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` | The integration's installation. With `SENTRY_WEBHOOK_SECRET` as its client secret, the server mints its own tokens. |
| `SENTRY_AUTH_TOKEN` | Optional. A fixed token used instead of minted ones, with `SENTRY_ORG` and `SENTRY_PROJECT`. It needs `event:read`, `event:write` and `org:read`. |
| `SENTRY_POLL` | `off` leaves only the webhook. |
| `SENTRY_POLL_INTERVAL_MS` | The time between polls. Default 1000, at least 500. |
| `SENTRY_DSN` | The DSN the demo app reports to. |

`sentry:setup` writes `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` and `SENTRY_WEBHOOK_SECRET`.

With the group set, the server polls the issue list every `SENTRY_POLL_INTERVAL_MS`.

### Deepgram

| Variable | What it does |
| --- | --- |
| `DEEPGRAM_API_KEY` | The Deepgram group. |
| `DEEPGRAM_MODEL` | Optional. Default `nova-3`. |
| `FAKE_TRANSCRIPT` | Without `DEEPGRAM_API_KEY`, what the fake transcriber hears. Default `Also log a warning before returning 400`. Set it to an empty value to make every voice tweak fail as unheard. |

### Demo

| Variable | What it does |
| --- | --- |
| `DEMO_APP_URL` | Makes `trigger-crash` crash the real demo app instead of opening a fake incident. |
| `DEMO_CRASH_COUNT` | How many crashing requests `trigger-crash` sends. Default 12. |
| `DEMO_CRASH_SPREAD_MS` | Over how many milliseconds it sends them. Default 2000. |

With `DEMO_APP_URL` set, the body `{"crash": "checkout" | "cart-quantity"}` picks the crash. Checkout is the default. The requests are checkouts of an empty cart, or quantity updates of a SKU the cart does not hold. The two are different Sentry issues in different functions, so they open two incidents (`demo/README.md`).

Without `DEMO_APP_URL`, the body `{"crash": "checkout" | "inventory" | "checkout-preview"}` picks the fake alert:

- `checkout` and `inventory` open two different incidents. `inventory` is a crash in another service, `inventory-api`.
- `checkout-preview` is another issue in the same function and release as `checkout`, so it joins that incident.

The variables of fake mode, `FAKE_AGENT_STEP_MS` and `FAKE_RETEST_MS`, are in [Fake mode in Running](running.md#fake-mode-with-no-credentials).

### Variables the scripts read

These are read by the setup and demo scripts, not by the server. They are not in `.env.example`.

| Variable | Read by | What it does |
| --- | --- | --- |
| `SENTRY_OWNER_TOKEN` | `sentry:setup` | A Sentry owner token, instead of the `sentry` CLI login. |
| `SENTRY_RESET_ANY_PROJECT` | `demo:reset` | Set to `1` to let `demo:reset` resolve the issues of a Sentry project other than `checkout-api`. Without it, `demo:reset` stops and does nothing (`apps/server/scripts/demo-reset.ts`). |
| `CLOUDFLARED` | `demo:up`, `demo:tunnel` | The `cloudflared` binary to run. Default `cloudflared` (`apps/server/scripts/demo-tunnel.ts`). |
| `DEMO_APP_PORT`, `DEMO_CONTROL_PORT`, `DEMO_PLUGIN_PORT` | the demo stack | Ports; see [Ports in use](running.md#ports-in-use). |
| `DEMO_PM2_HOME` | the demo stack | The home of the stack's pm2 daemon. Default `.data/pm2`. The members' logs go to `demo-logs` beside it; see [The stack under pm2](running.md#the-stack-under-pm2). |
| `SIM_HUB_PORT`, `SIM_AUDIO_DEVICE` | the simulator scenarios | See [Simulator scenarios](running.md#simulator-scenarios). |
| `VITE_SERVER_URL` | the plugin build | The server the plugin connects to; see [Packaging the plugin](#packaging-the-plugin). |

## One-time setup for the live services

```
pnpm --filter @oncall-hud/server notion:setup      # creates the Runbooks and Incident Log databases
pnpm --filter @oncall-hud/server sentry:setup      # creates the integration and alert, writes ids to .env
pnpm --filter @oncall-hud/server github:app-setup  # creates the GitHub App, waits for you to install it
pnpm demo:reset                                    # pushes the buggy 2.14.3 history to GITHUB_REPO
```

`sentry:setup` uses `SENTRY_ORG` and `SENTRY_PROJECT` from the environment. When they are unset it defaults to the organization `none-w04` and the project `checkout-api` (`apps/server/scripts/sentry-admin.ts`, `apps/server/scripts/sentry-setup.ts`). The tunnel script that points the Sentry webhook uses the same `SENTRY_ORG` default (`apps/server/scripts/demo-tunnel.ts`). Set both before you run it.

`demo:reset` resolves Sentry issues only in the project `checkout-api`, unless `SENTRY_RESET_ANY_PROJECT=1` is set.

### Manual checks of the live services

These scripts run by hand against the real services. None is part of `pnpm check`.

| Command | What it does |
| --- | --- |
| `pnpm --filter @oncall-hud/server notion:smoke` | Exercises both Notion ports against the real workspace and leaves one smoke-test page. |
| `pnpm --filter @oncall-hud/server slack:smoke` | Posts one labelled test thread through `SlackChannel` and prints a permalink per message. `--cleanup` deletes the messages the last run posted and posts nothing. |
| `pnpm --filter @oncall-hud/server stt:smoke` | Sends one spoken sentence through `DeepgramTranscriber` with the real key, and prints what came back and how long the round trip took. |
| `pnpm --filter @oncall-hud/server live-fix` | Runs the real workshop's diagnosis once on the fixture alert against `GITHUB_REPO` and prints timings. |
| `pnpm --filter @oncall-hud/server agent:smoke` | Runs the real workshop's diagnosis once with the real model on a local bare copy of the demo repository, so nothing is pushed and no PR is opened. Prints each turn and tool call, the result, the wall time and the tokens, and writes `artifacts/agent/smoke.json`. Needs `npm ci` in `demo/checkout-api` first. |
| `pnpm --filter @oncall-hud/server voice:live <server-url>` | The voice-to-PR check without the lens. It waits for an incident on the server with a tested fix, sends the `stt:smoke` sentence as a `VOICE_TWEAK`, and reports what the server heard and did. |

## GitHub App

`github:app-setup` registers a private GitHub App from a manifest. It connects the app to `GITHUB_REPO`, or to the repository given with `--repo owner/name`.

1. The script serves a page on `http://127.0.0.1:8797` and prints its address. `--port` changes the port. Open the page and press **Create the app on GitHub**. GitHub shows the app's name (`oncall-hud-<owner>`, editable) and its permissions. Press **Create GitHub App**. GitHub registers the app under the account or organization that owns the repository.
2. GitHub sends the browser back to the page. The script exchanges the code and writes `GITHUB_REPO`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE` and `GITHUB_APP_WEBHOOK_SECRET` to `.env`. The private key goes to `~/.config/oncall-hud/<app>.private-key.pem` with mode 600, outside the repository. The script stores the webhook secret for later. The server receives no GitHub webhooks yet.
3. The one manual step: install the app. The page and the terminal show the link (`https://github.com/apps/<app>/installations/new`). Choose **Only select repositories**, pick the repository and press **Install**.
4. The script asks GitHub every 3 s for the repository's installation. It then writes `GITHUB_APP_INSTALLATION_ID`, mints an installation token and lists the repository's branches with it to prove it works. It waits up to 15 minutes. Run it again to resume. It reuses the app already in `.env`.

The script prints no key, secret or token. You can then delete `GITHUB_TOKEN` from `.env`.

### How the server uses the app

The server signs a JWT with the key. It exchanges the JWT for an installation token scoped to `GITHUB_REPO` alone. It uses that token for the REST calls and for each git clone, fetch and push of the agent. It mints a new token when less than 5 minutes are left.

PRs show the app as their author.

The permissions the app asks for come from the calls `github.ts` and the agent make:

| Permission | Why |
| --- | --- |
| Contents: write | Clone the repository and push the fix branch; squash-merge the PR on accept; delete the branch on reject; list branches for `demo:reset` |
| Pull requests: write | Open the Draft PR, read it, mark it ready for review, comment on it and close it on reject |
| Metadata: read | Required of every GitHub App |

The flow has been tested only against a fake GitHub (`apps/server/src/github-app-setup.test.ts`). No app has been created with it yet.

## Pairing the glasses

The glasses hold no secret when installed.

On first launch the plugin asks the server for a pairing code. It shows the code on the lens in a box, `K 7 Q M  -  4 X H T`, with where to approve it and the time it stops being valid (10 minutes).

### Approve the code

Approve it as the owner, either way:

```
pnpm --filter @oncall-hud/server pair K7QM-4XHT --name "Rahul's G2"   # OWNER_SECRET and PORT from .env, or --server <url>
open http://localhost:8787/owner                                      # asks for OWNER_SECRET
```

The name is what Slack, Notion and the merge commit say approved a merge. It has at most 40 characters, and no `< > @` or markdown marks.

Within 2 s the glasses collect their token, store it and connect. A relaunch reconnects with the stored token.

A code that expires stays on the lens as expired until a tap asks for a new one.

### List and revoke devices

```
pnpm --filter @oncall-hud/server devices                     # id, name, paired, last seen or "connected now"
pnpm --filter @oncall-hud/server devices revoke dev_0a1b2c3d4e5f
```

Both take `--server <url>`, like `pair`.

The `/owner` page lists the same devices and has a Revoke button.

A revoked or unknown token sends the glasses back to the pairing screen, with a line that says which.

### Tools without a lens

Tools without a lens pair the same way with the owner secret. Each pairs as a device named after the tool, and revokes the one its last run paired:

- `demo:up`
- `demo:control`
- `demo:crash`
- `voice:live`
- `sim:live`
- `sim:live-board`, which pairs through the same rig as `sim:live` (`runLiveScenario` in `apps/plugin/sim/rig.ts`)

For how pairing and the tokens work, see [Pairing and device tokens in the safety model](safety-model.md#pairing-and-device-tokens).

## Packaging the plugin

```
VITE_SERVER_URL=https://your-server.example pnpm plugin:pack
```

The server's address is the one value fixed at build time. The plugin finds no server by itself.

The command does four things:

- It builds the plugin with that server URL.
- It checks that the build holds no development logging and that it can pair.
- It writes `apps/plugin/pkg/app.json`, with that server's origin as the only network whitelist entry.
- It runs `evenhub pack` into `apps/plugin/pkg/oncall-hud-0.1.0.ehpk`.

The package holds no secret. Each install pairs on first launch.

Packing needs no Even Hub login.

Use `pnpm plugin:pack`. `pnpm pack` alone is pnpm's own tarball command.

The package has been built and its build checked in the simulator. It has not been installed on a phone.
