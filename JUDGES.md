# For the judges

OnCall HUD is my entry in the AI Assistants & Work track. This page is the short way to see it, run it and check it against the judging criteria.

## What it is

**The problem.** An on-call engineer gets paged away from their laptop. Today that means finding the laptop before anything can be fixed.

**Who it's for.** Engineers on call for a production service that reports its errors to Sentry.

**How it works.** When the service crashes, a Claude agent reads the stack trace and the repository, writes a fix with a test, runs the suite and opens a draft pull request. The glasses show the incident on one card. The engineer accepts the fix with a 2-second hold, asks for a change by voice, or rejects it. The server merges the commit that was tested and keeps watching the errors.

**The track's apps.** Claude diagnoses the crash and writes the fix. Notion holds the runbooks the agent works from, the incident log and the post-mortem.

## See it

- [The live demo](https://youtu.be/YsiW6j8bgGM) is 3 minutes: a real crash, Sentry's alert, Claude's pull request, a voice tweak, and the merge on GitHub, on the Even Hub simulator.
- There's also an [anime short film](https://youtu.be/a02BT1VoLOs) about it.
- The [README](README.md#on-the-lens) has six screenshots of the lens.

## Run it in five minutes

You need Node 22.19 or later and pnpm 11.24.0, and no accounts or API keys. Every external service is faked locally: a scripted agent, a fake repository and a transcriber that always hears the same sentence.

```
pnpm install
cp .env.example .env
# set OWNER_SECRET in .env to the output of: openssl rand -hex 32
```

### The quick way

```
pnpm sim:e2e
```

This starts the real server with the fake services, opens the simulator and plays a whole incident on the lens: the crash, the diagnosis, a voice tweak, the accept, the merge and the resolved screen. A second run follows with several incidents open at once. It takes a few minutes and saves a screenshot of each step in `artifacts/sim/`. I've run it on macOS.

### By hand

Run each of these in its own terminal:

```
WATCH_MS=20000 WATCH_GRACE_MS=5000 pnpm dev:server
pnpm dev:plugin
apps/plugin/node_modules/.bin/evenhub-simulator http://127.0.0.1:5183
```

The lens shows a pairing code. Approve it, then send a crash:

```
pnpm --filter @oncall-hud/server pair <code> --name "Judge"
pnpm --filter @oncall-hud/server send-fake-sentry
```

The buttons under the simulator's lens are the ring: **Up** and **Down** scroll, **Click** is a tap, **Double Click** is a double tap, and **Long Press** is a hold for as long as you keep it pressed.

1. The lens goes from standby to the alert, then to the card with the cause, the fix and a revert.
2. Hold **Long Press** for a second or two and release. That is a voice tweak. The lens shows what it heard, and **Click** sends it. The fix line changes when the agent has revised the pull request.
3. **Click** on FIX to open the confirm screen. **Double Click** shows the diff, and **Click** goes back.
4. Hold **Long Press** for 2 seconds to accept. A 3-second undo window follows, then the merge.
5. After 20 seconds without errors the lens shows the incident resolved.

`pnpm check` runs the typecheck, the lint and the tests, all offline.

## Against the judging criteria

**Usefulness on G2.** The moment is a page that arrives when the laptop is out of reach. You open OnCall HUD when your on-call shift starts and leave it on standby. The lens stays dark while all is clear, and a crash turns it into the alert. The fix is on the lens about 20 seconds after the crash ([timings](docs/architecture.md#timings)), and the whole decision happens on the glasses.

**Read and write.** You read the error rate, the cause, the fix with its test results, and the diff of the pull request. The writes are short: a hold merges the pull request, two taps reject it, and a spoken sentence revises it. With the real services connected, each one lands there: the merge on GitHub, the update in Slack, the post-mortem in Notion.

**Technical execution.** The incident is a state machine shared by the server and the plugin ([architecture](docs/architecture.md#the-incident-state-machine)). One test posts a signed Sentry webhook to a real server and follows the incident to resolved over a real WebSocket, and the simulator scenarios drive the real plugin through every screen ([testing](docs/testing.md)). The server picks its open incidents up again after a restart.

**UX for display and voice.** Every screen is laid out for 576 × 288, with each line measured against the lens font so nothing wraps or clips. A merge takes a deliberate 2-second hold and can be undone for 3 seconds. A voice tweak is read back before anything is sent. Between incidents the lens is dark, so nothing sits in your view while you get on with your day. A tap shows one dim line that says all is clear.

**Business potential and safety.** The buyers are teams that already pay for an on-call rota and for Sentry. PagerDuty had 15,351 paying customers in January 2026 ([its results for the year](https://investor.pagerduty.com/news/news-details/2026/PagerDuty-Announces-Fourth-Quarter-and-Full-Year-Fiscal-2026-Financial-Results)), and every one of them has engineers who get paged away from a laptop. They'd pay for a shorter time from the page to the fix. In the live runs the fix was on the lens 20 to 22 seconds after the crash, and the merge was on GitHub 7 to 9 seconds after the hold ([timings](docs/architecture.md#timings)). I'd charge per on-call seat. The server is self-hosted, so a company's code and keys stay on its own network.

The agent has seven tools to read, search and edit a checkout, run its tests and submit, and no shell or network access, it can't submit a fix unless every test passed after its last edit, and only the commit that was tested is merged. Only paired glasses can act. The server is self-hosted, and the glasses reach it over the owner's own Tailscale network. [Safety model](docs/safety-model.md) has every rule and the file that enforces it.

## What to know

- **Built during the hackathon.** Nothing in this project existed before November 23, 2026. I started work on it on November 25. It uses open-source libraries and the services' public APIs.
- **Open while you're on call.** Even Hub shows one app at a time, and a plugin in the background can't raise an alert. So the plugin is for the hours you're on call: you open it at the start of the shift and it waits on standby. I'd like Even Hub to let a plugin open on a notification the wearer has opted into, which is the first of the [feature requests](#feature-requests). If the plugin is closed when a crash comes in, you can make the same decision on a page the server serves at `/oncall` ([README](README.md#on-your-phone)).
- **The agent isn't told the answer.** Its prompt in `apps/server/src/fixer/prompt.ts` names no bug in the demo app, and its examples come from an unrelated one. It has `grep`, `list_files` and `read_file` to follow a cause outside the stack trace. The Notion runbook it gets for `checkout-api` describes the service and how to find a root cause, not a fix.
- **A crash with its cause outside the stack trace.** `checkout-api` has a third crash for this. A cart created with the currency `eur` crashes later, at checkout, in `tax` in `src/checkout.ts`. The checkout request is valid. The bug is in `cartCurrency` in `src/carts.ts`, which checks the code in upper case and stores it as typed, and no frame of the stack trace is in that file. With the real model on a local copy of the demo repository, the agent read `src/carts.ts`, fixed the bug there and added a test, in 3 turns and 12 seconds. `pnpm --filter @oncall-hud/server agent:smoke --crash currency` runs it with your Claude credentials, and `pnpm demo:crash --crash currency` fires it in the live demo.
- **On G2 glasses.** The plugin has run on G2 glasses from the Even Hub beta, up to version 0.2.3. It paired over Tailscale and took a live crash in each of the two demo services to the end with the temple touch: the dark lens lighting up with the alert, the diff, a change spoken into the glasses' microphone, and the hold that merged the fix. Each merge commit on GitHub names the glasses: [the fix in `checkout-api`](https://github.com/Om-Alve/checkout-api-demo/commit/871d99209b46f1f693da1fc6b3d26e83bf0d1f7c) and [the fix in `inventory-api`](https://github.com/Om-Alve/inventory-api-demo/commit/35352f5812256e33bbf9f3d109b26b3227a7bc85). It stayed on the lens with the phone locked. The demo video is from the simulator, and [Limitations](docs/limits.md) says what I haven't measured on hardware.
- **The package.** [`release/oncall-hud-0.2.3.ehpk`](release/oncall-hud-0.2.3.ehpk) is the packed plugin. The same build is on Even Hub as a beta. It holds no server address: each person enters their own server's Tailscale address on the phone ([setup](docs/setup.md#reaching-the-server-from-the-glasses)).
- **Your own project.** [Setup](docs/setup.md#your-own-project-and-sentry) covers pointing the server at your own repository and Sentry project. One server can take several repositories: `GITHUB_REPO` lists them, and each takes the incidents of its own Sentry project ([setup](docs/setup.md#more-than-one-repository)). The live demo runs two, [`checkout-api`](https://github.com/Om-Alve/checkout-api-demo) and [`inventory-api`](https://github.com/Om-Alve/inventory-api-demo), and `pnpm sim:live-repos` fixes a crash in each on the lens.
- **No secrets in the repository.** `.env.example` lists every variable with its value blank.

## Feature requests

These are the gaps I worked around in the APIs I used.

1. **Even Hub can't open a plugin from a notification.** A plugin in the background can't raise an alert, so OnCall HUD has to stay open for the whole shift. With a push the wearer has opted into, a P1 could wake the lens from any app.
2. **Even Hub has no haptic pulse on the R1 ring.** I'd use one for a critical alert and for the end of the 2-second hold.
3. **Even Hub's dashboard takes no status from a plugin.** A pill such as `ALL GREEN` or `1 P1 ACTIVE` would show when you tilt your head up.
4. **Even Hub's docs say the network whitelist takes no wildcards.** `https://*.ts.net` works all the same, and a plugin with a self-hosted server depends on it ([Limitations](docs/limits.md#hardware)). I'd like wildcard hosts documented and supported.
5. **Sentry's alert webhook is slow.** The alert reached the webhook 17 to 25 seconds after the crash, and the issue was in Sentry's issue list after 7 to 8. The server polls that list once a second to make up the difference.
