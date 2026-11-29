# Setup

Here's how to install OnCall HUD, point it at your own project, configure its environment, set up the live services, connect and pair the glasses and package the plugin. Once that's done, [Running](running.md) covers running the server, the simulator scenarios and the live demo.

## Prerequisites

- Node 22.19 or later, for Pi Durable, the agent's harness. The demo app in `demo/checkout-api` needs Node 22.18 or later, because it runs its TypeScript sources directly (`demo/checkout-api/package.json`, `engines`).
- pnpm 11.24.0.
- git and npm.

For the live demo you also need `cloudflared` for the tunnel, and for `sentry:setup` either the `sentry` CLI logged in as an owner of the organization or `SENTRY_OWNER_TOKEN`.

Run every command from the repository's root, the directory that holds `package.json`.

## First run

1. Install the dependencies:

   ```
   pnpm install
   (cd demo/checkout-api && npm ci)   # the demo apps' dependencies; needs the network
   (cd demo/inventory-api && npm ci)
   ```

2. Copy the example environment:

   ```
   cp .env.example .env
   ```

3. Set `OWNER_SECRET` in `.env`. The server won't start without it. You can generate one with:

   ```
   openssl rand -hex 32
   ```

   It has to be 32 to 256 letters, digits, `-` or `_` (`apps/server/src/config.ts`).

With the copied `.env`, the server starts in fake mode. `SENTRY_WEBHOOK_SECRET` ships as `change-me`, which works in fake mode, and every credential group ships blank. [Fake mode in Running](running.md#fake-mode-with-no-credentials) covers running the server from there.

### The demo stack test

If the demo app's dependencies aren't installed, `pnpm check` skips the demo stack test (`apps/server/src/demo-stack.test.ts`), because installing them needs the network and the check must not. Vitest prints the test as skipped and the file warns `SKIPPED demo stack`, so check the count before you trust a pass.

## Your own project and Sentry

One server can work on [several repositories](#more-than-one-repository), each with its own Sentry project. Each service switches on when its variables are in `.env`, and the ones you leave out stay fake. [Environment variables](#environment-variables) describes every variable named here.

I've only run the server live against the two demo repositories, `checkout-api` and `inventory-api`. Treat the first run on your own project as a trial.

> [!WARNING]
> The agent's test run is not sandboxed, and by default an accept merges into `main`. Only point the server at a repository whose `main` you trust. See [Safety model](safety-model.md#the-test-run-is-not-sandboxed).

1. **Check that the agent can test your repository.** It clones `GITHUB_REPO` and works from `main`. With no other instruction it installs with `npm ci` and tests with `npm test`, and expects TAP output. For anything else, add a policy file, `.oncall-hud.json`, to the root of `main`. It names the install and test commands and how to read the test count: `tap`, `vitest`, `unittest`, `go-test` or `exit-code`. It can also protect paths and limit the size of a change. [The policy file](safety-model.md#the-policy-file) has an example.

2. **Connect GitHub.** Set `GITHUB_REPO=owner/name` and `GITHUB_TOKEN`, a personal token with contents and pull request write access to that repository. `pnpm --filter @oncall-hud/server github:app-setup` creates a [GitHub App](#github-app) to use instead, but that path hasn't run against GitHub itself yet.

3. **Connect Claude.** Set `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`.

4. **Connect Sentry.** Your app has to report its errors to a Sentry project already. Set `SENTRY_ORG` and `SENTRY_PROJECT`, then run:

   ```
   pnpm --filter @oncall-hud/server sentry:setup
   ```

   It needs the `sentry` CLI logged in as an owner of the organization, or `SENTRY_OWNER_TOKEN`. It creates an internal integration named OnCall HUD and an issue alert in that project, and writes `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` and `SENTRY_WEBHOOK_SECRET` to `.env`.

   From then on the server polls the project's issue list once a second, and opens an incident for an issue that is new or has come back after a resolve. Polling needs no public address. Sentry's webhook is a second way in and does need one, which is what `pnpm demo:tunnel` gives the demo.

5. **Add the optional services.**

   | Service | Without it | To add it |
   | --- | --- | --- |
   | Slack | No triage thread and no updates for the team | The [Slack](#slack) variables |
   | Notion | No runbook, incident log or post-mortem | The [Notion](#notion) variables, then `pnpm --filter @oncall-hud/server notion:setup` |
   | Deepgram | A voice tweak hears the demo's fixed sentence | `DEEPGRAM_API_KEY`. Without it, set `FAKE_TRANSCRIPT=` to an empty value, so a voice tweak fails instead |

6. **Decide what an accept does.** By default it squash-merges the PR into `main`. With `ACCEPT_MODE=ready` it only marks the PR ready for review, and a person merges it on GitHub. Use that if `main` requires a review. It has only run against the fake GitHub in the tests so far.

7. **Start the server:**

   ```
   pnpm --filter @oncall-hud/server start
   ```

   Its first line lists each adapter as real or `fake`. A `fake` you didn't expect means that service's variables are incomplete. `runbooks=none` is what a real agent gets without Notion.

8. **Connect your glasses.** See [Reaching the server from the glasses](#reaching-the-server-from-the-glasses).

## Environment variables

`.env.example` describes every variable the server reads.

The credential groups are all-or-nothing, so set every variable in a group or none of them. If a group has only some of its variables set, the server stops and names the missing ones. An empty value counts as unset.

### Server

| Variable | What it does |
| --- | --- |
| `PORT` | The server's HTTP and WebSocket port. Default 8787. |
| `SENTRY_WEBHOOK_SECRET` | Signs `POST /webhooks/sentry`. Required even in fake mode, where any value works. |
| `OWNER_SECRET` | Required. Approves and revokes glasses (see [Pairing the glasses](#pairing-the-glasses)). Generate it with `openssl rand -hex 32`. |
| `DEVICES_FILE` | The paired glasses and phones. Default `devices.json` beside the state file. |
| `SERVER_URL` | The address a phone reaches the server at, such as `https://<machine>.<tailnet>.ts.net:8787`. With it, the Slack messages that ask for a decision link to [the phone page](#the-phone-page). Only the origin is kept. |
| `STATE_FILE` | The state file. Default `.data/state.json`. |
| `MAX_AGENTS` | How many agents can diagnose at once. Default 2, at least 1. |
| `WATCH_MS` | How long the server watches the incident's errors after a merge. Default 300000 (5 minutes). |
| `WATCH_GRACE_MS` | The start of the watch, during which errors don't count. Default 60000 (1 minute). Must be less than `WATCH_MS`. |

### The state file

The server keeps this in `.data/state.json`, or in `STATE_FILE`:

- the open incidents, with their root cause and Slack thread
- the ten latest closed incidents
- the closed incidents' Sentry issues
- every branch the workshop pushed
- the next incident number

The server rewrites the file after every change, so a restart picks the open incidents up again. It carries on each incident's Slack thread and the numbering instead of starting again at INC-204, and it names the closed incident a repeat came from.

After a restart, a diagnosis that was running starts over. A voice tweak in progress is dropped with a note on the cockpit, unless it had already been pushed, in which case it's on the cockpit. An accept in its undo window has to be made again.

The current file format is version 3 (`apps/server/src/state.ts`). The server reads older files too (`packages/protocol/src/persist.ts`, `parsePersistedState`). From a version 2 file it keeps the counter and the open incidents, and from a version 1 file only the counter.

The file belongs to one checkout. Another checkout starts at INC-204.

### GitHub

| Variable | What it does |
| --- | --- |
| `GITHUB_REPO` | The repository the fixes go to, as owner/name, or [several of them](#more-than-one-repository) separated by commas. The demo uses `checkout-api`'s repository, then `inventory-api=` and that app's repository. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_APP_INSTALLATION_ID` | The GitHub App group, written by `github:app-setup` (see [GitHub App](#github-app)). |
| `GITHUB_TOKEN` | A personal token with contents and pull request write access, to use instead of the App. |
| `GITHUB_APP_WEBHOOK_SECRET` | Written by `github:app-setup`. The server doesn't receive GitHub webhooks yet and doesn't read it. |
| `ACCEPT_MODE` | `merge` or `ready`. Default `merge`. With `ready`, an accept only marks the PR ready for review and says so in the incident's Slack thread. The incident stays merging until someone merges the PR on GitHub, and the watch starts then. If the PR is closed on GitHub instead, the incident goes back to ready. |

Set `GITHUB_REPO` along with either the App group or `GITHUB_TOKEN`. If both are set, the App wins.

### More than one repository

`GITHUB_REPO` takes one repository or several, separated by commas:

```
GITHUB_REPO=acme/checkout-api,acme/orders-api,billing=acme/billing-service
SENTRY_PROJECT=checkout-api
```

The first repository is the default one. Each later one takes the incidents of the Sentry project named like the repository, here `orders-api`. Where the project's slug differs from the repository's name, write the slug before it, as in `billing=acme/billing-service`.

An alert names its Sentry project. An incident on a project that has a repository of its own is fixed there, and an incident on any other project is fixed in the first repository. The server polls `SENTRY_PROJECT` and every project `GITHUB_REPO` names, each once a second.

Each repository has its own `main`, its own merge queue and its own policy file. A merge on one repository re-tests the open proposals of that repository alone. `MAX_AGENTS` is one limit across them all.

`GITHUB_TOKEN`, or the GitHub App's installation, has to reach every repository, and the Sentry integration has to see every project. `github:app-setup` connects the app to the first repository.

The live demo runs this way, with `checkout-api` and `inventory-api`. [sim:live-repos](running.md#simlive-repos) fixes a crash in each on the lens.

### Claude

| Variable | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | The Claude group. Set both or neither. |
| `ANTHROPIC_BASE_URL` | Optional. |
| `ANTHROPIC_EFFORT` | Optional. `low`, `medium` or `high`. Default `medium`. |
| `FIXER_MAX_TURNS` | The agent's turn limit for one run. Default 80. |
| `FIXER_BUDGET_MS` | The agent's time budget for one run. Default 900000 (15 minutes). |

The agent needs the GitHub group as well.

### Slack

| Variable | What it does |
| --- | --- |
| `SLACK_BOT_TOKEN` | A bot token with the scopes `chat:write` and `chat:write.public`. |
| `SLACK_INCIDENTS_CHANNEL`, `SLACK_STATUS_CHANNEL` | The channel ids for incident threads and status updates. |
| `ONCALL_HANDLE`, `BACKUP_HANDLE` | The names the messages mention. |

### Notion

| Variable | What it does |
| --- | --- |
| `NOTION_TOKEN`, `NOTION_PARENT_PAGE_ID` | The integration's token, and the id of a page shared with the integration. |

### Sentry

| Variable | What it does |
| --- | --- |
| `SENTRY_ORG`, `SENTRY_PROJECT` | The organization and project. |
| `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` | The integration's installation. With `SENTRY_WEBHOOK_SECRET` as its client secret, the server mints its own tokens. |
| `SENTRY_AUTH_TOKEN` | Optional. A fixed token to use instead of minted ones, with `SENTRY_ORG` and `SENTRY_PROJECT`. It needs `event:read`, `event:write` and `org:read`. |
| `SENTRY_POLL` | `off` leaves only the webhook. |
| `SENTRY_POLL_INTERVAL_MS` | The time between polls. Default 1000, at least 500. |
| `SENTRY_DSN` | The DSNs the demo apps report to: `checkout-api`'s, then `inventory-api`'s after a comma. |

`sentry:setup` writes `SENTRY_CLIENT_ID`, `SENTRY_INSTALLATION_ID` and `SENTRY_WEBHOOK_SECRET`. With the group set, the server polls the issue list every `SENTRY_POLL_INTERVAL_MS`.

### Deepgram

| Variable | What it does |
| --- | --- |
| `DEEPGRAM_API_KEY` | The Deepgram group. |
| `DEEPGRAM_MODEL` | Optional. Default `nova-3`. |
| `FAKE_TRANSCRIPT` | What the fake transcriber hears when `DEEPGRAM_API_KEY` is unset. Default `Also log a warning before returning 400`. An empty value makes every voice tweak fail as unheard. |

### Demo

| Variable | What it does |
| --- | --- |
| `DEMO_APP_URL` | Makes `trigger-crash` crash a real demo app instead of opening a fake incident: `checkout-api`'s URL, then `inventory-api`'s after a comma. `demo:up` sets it. |
| `DEMO_CRASH_COUNT` | How many crashing requests `trigger-crash` sends. Default 12. |
| `DEMO_CRASH_SPREAD_MS` | How many milliseconds it spreads them over. Default 2000. |

With `DEMO_APP_URL` set, the body `{"crash": "checkout" | "cart-quantity" | "currency" | "inventory"}` picks the crash, and checkout is the default. `inventory` reserves a negative quantity in `inventory-api`. The other three crash `checkout-api`: a checkout of an empty cart, a quantity update for a SKU the cart doesn't hold, and a checkout of a cart created with the currency `eur`. They are different Sentry issues in different functions, so each opens its own incident (`demo/README.md`).

Without `DEMO_APP_URL`, the body `{"crash": "checkout" | "inventory" | "checkout-preview"}` picks the fake alert instead. `checkout` and `inventory` open two different incidents. `inventory` is a crash in another service, `inventory-api`. `checkout-preview` is another issue in the same function and release as `checkout`, so it joins that incident.

Fake mode's own variables, `FAKE_AGENT_STEP_MS` and `FAKE_RETEST_MS`, are in [Fake mode in Running](running.md#fake-mode-with-no-credentials).

### Variables the scripts read

The setup and demo scripts read these, not the server. They aren't in `.env.example`.

| Variable | Read by | What it does |
| --- | --- | --- |
| `SENTRY_OWNER_TOKEN` | `sentry:setup` | A Sentry owner token, to use instead of the `sentry` CLI login. |
| `SENTRY_RESET_ANY_PROJECT` | `demo:reset` | Set to `1` to let `demo:reset` resolve the issues of a Sentry project other than `checkout-api`. Without it, `demo:reset` stops and does nothing (`apps/server/scripts/demo-reset.ts`). |
| `CLOUDFLARED` | `demo:up`, `demo:tunnel` | The `cloudflared` binary to run. Default `cloudflared` (`apps/server/scripts/demo-tunnel.ts`). |
| `DEMO_APP_PORT`, `DEMO_CONTROL_PORT`, `DEMO_PLUGIN_PORT` | the demo stack | Ports. See [Ports in use](running.md#ports-in-use). |
| `DEMO_PM2_HOME` | the demo stack | The home of the stack's pm2 daemon. Default `.data/pm2`. The members' logs go to `demo-logs` beside it (see [The stack under pm2](running.md#the-stack-under-pm2)). |
| `SIM_HUB_PORT`, `SIM_AUDIO_DEVICE` | the simulator scenarios | See [Simulator scenarios](running.md#simulator-scenarios). |
| `VITE_SERVER_URL` | the plugin build | Fixes a build to one server (see [A build for one server](#a-build-for-one-server)). Unset, a production build asks for the address on the phone, and the dev server uses `http://localhost:8787`. |

## One-time setup for the live services

```
pnpm --filter @oncall-hud/server notion:setup      # creates the Runbooks and Incident Log databases
pnpm --filter @oncall-hud/server sentry:setup      # creates the integration and alert, writes ids to .env
pnpm --filter @oncall-hud/server github:app-setup  # creates the GitHub App, waits for you to install it
pnpm demo:reset                                    # pushes each demo app's buggy history to its repository
```

`sentry:setup` takes `SENTRY_ORG` and `SENTRY_PROJECT` from the environment. If they're unset, it falls back to the organization `none-w04` and the project `checkout-api` (`apps/server/scripts/sentry-admin.ts`, `apps/server/scripts/sentry-setup.ts`). The tunnel script that points the Sentry webhook uses the same `SENTRY_ORG` default (`apps/server/scripts/demo-tunnel.ts`), so set both before you run it.

`demo:reset` only resolves Sentry issues in the projects `checkout-api` and `inventory-api`, unless `SENTRY_RESET_ANY_PROJECT=1` is set. It resets `inventory-api`'s repository when `GITHUB_REPO` names one for that project.

### Manual checks of the live services

You run these scripts by hand against the real services. None of them is part of `pnpm check`.

| Command | What it does |
| --- | --- |
| `pnpm --filter @oncall-hud/server notion:smoke` | Exercises both Notion ports against the real workspace and leaves one smoke-test page. |
| `pnpm --filter @oncall-hud/server slack:smoke` | Posts one labelled test thread through `SlackChannel` and prints a permalink per message. `--cleanup` deletes the messages the last run posted and posts nothing. |
| `pnpm --filter @oncall-hud/server stt:smoke` | Sends one spoken sentence through `DeepgramTranscriber` with the real key, and prints what came back and how long the round trip took. |
| `pnpm --filter @oncall-hud/server live-fix` | Runs the real workshop's diagnosis once on the fixture alert against `GITHUB_REPO` and prints timings. |
| `pnpm --filter @oncall-hud/server agent:smoke` | Runs the real workshop's diagnosis once with the real model on a local bare copy of the demo repository, so nothing is pushed and no PR is opened. Prints each turn and tool call, the result, the wall time and the tokens, and writes `artifacts/agent/smoke.json`. Needs `npm ci` in `demo/checkout-api` first. |
| `pnpm --filter @oncall-hud/server voice:live <server-url>` | The voice-to-PR check without the lens. Waits for an incident on the server with a tested fix, sends the `stt:smoke` sentence as a `VOICE_TWEAK`, confirms the transcript that comes back, and reports what the server heard and did. |

## GitHub App

`github:app-setup` registers a private GitHub App from a manifest and connects it to `GITHUB_REPO`, or to the repository you pass with `--repo owner/name`.

1. The script serves a page on `http://127.0.0.1:8797` and prints its address (`--port` changes the port). Open the page and press **Create the app on GitHub**. GitHub shows the app's name (`oncall-hud-<owner>`, which you can edit) and its permissions. Press **Create GitHub App**, and GitHub registers the app under the account or organization that owns the repository.
2. GitHub sends the browser back to the page. The script exchanges the code and writes `GITHUB_REPO`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE` and `GITHUB_APP_WEBHOOK_SECRET` to `.env`. The private key goes to `~/.config/oncall-hud/<app>.private-key.pem` with mode 600, outside the repository. The webhook secret is stored for later, since the server doesn't receive GitHub webhooks yet.
3. Install the app. This is the one manual step. The page and the terminal both show the link (`https://github.com/apps/<app>/installations/new`). Choose **Only select repositories**, pick the repository and press **Install**.
4. The script asks GitHub every 3 s for the repository's installation. When it finds it, it writes `GITHUB_APP_INSTALLATION_ID`, mints an installation token and lists the repository's branches with it to prove it works. It waits up to 15 minutes, and you can run it again to resume. A rerun reuses the app already in `.env`.

The script never prints a key, secret or token. Once it's done, you can delete `GITHUB_TOKEN` from `.env`.

### How the server uses the app

The server signs a JWT with the key and exchanges it for an installation token scoped to `GITHUB_REPO` alone. It uses that token for the REST calls and for every git clone, fetch and push the agent does, and mints a new one when less than 5 minutes are left. PRs show the app as their author.

The permissions the app asks for come from the calls that `github.ts` and the agent make:

| Permission | Why |
| --- | --- |
| Contents: write | Clone the repository and push the fix branch, squash-merge the PR on accept, delete the branch on reject, list branches for `demo:reset` |
| Pull requests: write | Open the Draft PR, read it, mark it ready for review, comment on it and close it on reject |
| Metadata: read | Required of every GitHub App |

I've only tested the flow against a fake GitHub (`apps/server/src/github-app-setup.test.ts`), and haven't created an app with it yet.

## Pairing the glasses

The glasses hold no secret when they're installed. Once the plugin knows its server, it asks the server for a pairing code and shows it on the lens in a box, `K 7 Q M  -  4 X H T`, along with where to approve it and how long it stays valid (10 minutes).

### Approve the code

You approve the code as the owner, with either of these:

```
pnpm --filter @oncall-hud/server pair K7QM-4XHT --name "Rahul's G2"   # OWNER_SECRET and PORT from .env, or --server <url>
open http://localhost:8787/owner                                      # asks for OWNER_SECRET
```

The name is who Slack, Notion and the merge commit say approved a merge. It can be up to 40 characters, with no `< > @` or markdown marks.

Within 2 s the glasses collect their token, store it and connect, and a relaunch reconnects with the stored token. If the code expires, it stays on the lens as expired until a tap asks for a new one.

### List and revoke devices

```
pnpm --filter @oncall-hud/server devices                     # id, name, paired, last seen or "connected now"
pnpm --filter @oncall-hud/server devices revoke dev_0a1b2c3d4e5f
```

Both take `--server <url>`, like `pair`. The `/owner` page lists the same devices and has a Revoke button.

A revoked or unknown token sends the glasses back to the pairing screen, with a line saying which of the two it was.

### Tools without a lens

Tools that don't have a lens pair the same way, with the owner secret. Each one pairs as a device named after the tool, and revokes the device its last run paired. These are `demo:up`, `demo:control`, `demo:crash`, `voice:live`, `sim:live`, and `sim:live-board`, which pairs through the same rig as `sim:live` (`runLiveScenario` in `apps/plugin/sim/rig.ts`).

[Pairing and device tokens in the safety model](safety-model.md#pairing-and-device-tokens) explains how pairing and the tokens work.

## Reaching the server from the glasses

The plugin runs in the Even Realities app on your phone, so the phone has to reach the server. The published build does that over [Tailscale](https://tailscale.com), which keeps the server off the public internet.

1. Install Tailscale on the server's machine and on the phone, and sign in to the same tailnet on both.
2. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
3. On the server's machine, share the server inside the tailnet:

   ```
   tailscale serve --bg 8787
   ```

   It prints the address, `https://<machine>.<tailnet>.ts.net`.

   If that machine already serves something else there, use port 8787 instead, and enter the address with `:8787` in the next step:

   ```
   tailscale serve --bg --https=8787 8787
   ```
4. Open OnCall HUD in the Even Realities app. The lens says to look at the phone, and the plugin's page on the phone asks for the server address. Enter the machine's Tailscale name, `<machine>.<tailnet>.ts.net`. A name without a scheme means `https`.
5. The lens shows a pairing code. Approve it as [Pairing the glasses](#pairing-the-glasses) describes. The owner's page is at the same address, `/owner`.

The plugin remembers the server and the token it was paired with. **Change server** on the phone page forgets both and asks again.

The published build can only reach `https://*.ts.net` addresses, on the default port or 8787, because that is its network whitelist and the Even app blocks every other address. For a server at any other address, [pack a build for it](#a-build-for-one-server).

Only the phone needs to reach the server this way. The server still calls Sentry, GitHub, Slack, Notion and Deepgram itself.

## The phone page

The server serves a page at `/oncall`. It's a second place to decide, for when the plugin is closed, or when a change is easier to read on a screen than on the lens. It needs no install and no build.

1. Open `https://<machine>.<tailnet>.ts.net/oncall` in the phone's browser, with Tailscale on. A laptop's browser works the same way.
2. The page shows a pairing code. Approve it as [Pairing the glasses](#pairing-the-glasses) describes, with a name such as `"Om's phone"`. The page keeps its token in the browser's storage for that address and reconnects with it.
3. Set `SERVER_URL` in `.env` to the server's address and restart the server.

### What the page shows

Each open incident has a card with the alert, the cause, the error rate and the Sentry issue. Under it is each proposal with its PR, its test result and its diff. The diff is the one the lens shows, up to 120 lines, and the PR link has the rest. The card changes by itself as the incident does.

- **Hold to merge.** Hold the button for 2 seconds. Releasing early sends nothing. An **Undo** button then shows for the server's 3 seconds.
- **Ask.** Type a change for the agent. It revises the same PR and reruns the tests, as a spoken change does.
- **Reject.** The first tap says what the reject will do, and the second sends it.

A proposal that can't be accepted has no button, and the card gives the same reason the lens gives.

### The link in Slack

With `SERVER_URL` set, the message that says a fix is ready, and the one that says errors came back, carry a link to the incident on the page:

```
🚨 P1 checkout-api: Claude root-caused INC-204 + fix PR #412 (18/18 tests ✓) ready -> Open OnCall HUD
On call: @om
No glasses are connected. Decide on your phone: https://<machine>.<tailnet>.ts.net/oncall#INC-204
```

The third line reads `Or on your phone: …` while a paired device has a socket open. The server can't tell glasses from a phone, so an open phone page counts as connected. The page sends no notification of its own. The push to the phone is Slack's, from the mention in `ONCALL_HANDLE`.

## Packaging the plugin

```
pnpm plugin:pack
```

This packs the published build into `apps/plugin/pkg/oncall-hud-<version>.ehpk`. It holds no server address and no secret: the wearer enters the address on the phone, and each install pairs on first launch. Its network whitelist is the one in `apps/plugin/app.json`: `https://*.ts.net` and `wss://*.ts.net`, each also with port 8787. You don't need an Even Hub login to pack it.

The command checks that the build has no development logging and can pair. It also fails if the build mentions a URL outside the whitelist, because the Even Hub review rejects such a build. [Publishing](publishing.md) covers the upload and the review.

Use `pnpm plugin:pack`, because `pnpm pack` on its own is pnpm's tarball command.

### A build for one server

```
VITE_SERVER_URL=https://your-server.example pnpm plugin:pack
```

With `VITE_SERVER_URL` the build is fixed to that server. It shows no address form, and its whitelist is that server's origin alone. Use this for a server that isn't on Tailscale. To upload it to your own Even Hub account, change `package_id` in `apps/plugin/app.json` to one of your own first, since each id belongs to one account.

The published build has run on a phone and glasses. The build for one server has only run in the simulator.
