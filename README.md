# OnCall HUD

Fix production crashes from your glasses. When your app breaks, a Claude agent writes a fix and tests it, and you approve it on your Even G2 with a two-second hold.

- Try it in your browser, no install: https://oncallhud.omalve.com
- Watch the live demo (3 minutes): https://youtu.be/YsiW6j8bgGM
- Watch the anime short film: https://youtu.be/a02BT1VoLOs
- Judging? [JUDGES.md](JUDGES.md) is the short way in.

[![Watch the live demo](https://img.youtube.com/vi/YsiW6j8bgGM/maxresdefault.jpg)](https://youtu.be/YsiW6j8bgGM)

I built this for the [Even Realities Heads Up Hackathon](https://dorahacks.io/hackathon/even-realities/), in the AI Assistants & Work track. Nothing in this project existed before November 23, 2026. I started work on it on November 25.

## How it works

1. A request crashes a demo app, such as `checkout-api`. Sentry picks up the error and the server opens an incident.
2. A Claude agent reads the stack trace and the repo, fixes the bug, adds a test, runs the suite and opens a draft PR. If it can tell which commit introduced the bug, the server also prepares a revert of that commit.
3. Your glasses show the incident on one card, with the error rate, the cause, and the fix with its test results.
4. You accept with a 2-second hold, reject, or hold the ring and say what you want changed. The lens shows what it heard, and nothing reaches the agent until you confirm it.
5. The server merges the commit that was tested and keeps watching the errors. If they don't stop, it offers a rollback.

Even Hub runs one app at a time, so you open OnCall HUD when your shift starts and leave it running. While nothing is wrong the lens is blank, and you can wear the glasses as normal. When something crashes the alert appears, and the fix is there about 20 seconds later. [Architecture](docs/architecture.md) goes through the whole flow.

## On the lens

These are screenshots of the plugin on the Even Hub simulator, at the lens's 576 × 288 pixels. `pnpm sim:screens` takes them against a scripted server, so the incident in them is sample data.

| | |
| --- | --- |
| ![The lens while Claude works on the crash](docs/images/lens-diagnosing.png)<br>Claude is working on the crash. | ![The incident card with the error rate, the cause and the fix](docs/images/lens-cockpit.png)<br>The incident card has the error rate, the cause, and the fix with its test results. |
| ![The lens recording a spoken change](docs/images/lens-voice.png)<br>Hold the ring and say what you want changed. | ![The diff of the pull request on the lens](docs/images/lens-pr.png)<br>The PR's diff, six lines at a time. |
| ![The confirm screen after a two-second hold](docs/images/lens-accept.png)<br>A 2-second hold accepts the fix. | ![The lens after the incident is resolved](docs/images/lens-resolved.png)<br>The fix is merged and the errors have stopped. |

## Try it

The quickest way is the simulator at https://oncallhud.omalve.com. It runs the project's own server and plugin code in your browser, with the agent, GitHub, Slack, Notion and Sentry as scripted fakes.

To run it yourself, you need Node 22.19 or later and pnpm 11.24.0. You don't need any accounts or API keys. Without them, every external service is faked locally.

```
pnpm install
cp .env.example .env
# set OWNER_SECRET in .env to the output of: openssl rand -hex 32
pnpm check          # typecheck, lint and tests, all offline
pnpm dev:server     # the server on port 8787
pnpm --filter @oncall-hud/server send-fake-sentry   # posts a signed fixture alert
```

To see the incident on the lens, run `pnpm dev:plugin` and open `http://127.0.0.1:5183` with `apps/plugin/node_modules/.bin/evenhub-simulator`. The first launch shows a pairing code, which you approve with `pnpm --filter @oncall-hud/server pair <code> --name "My G2"`.

[Running](docs/running.md) covers the simulator scenarios and the live demo.

## Use it on your own project

One server can work on several repositories, each with its own Sentry project. Each service switches on when its keys are in `.env`, and the rest stay fake.

1. Make sure one command runs your repository's tests. The default is `npm test`; anything else goes in a policy file, `.oncall-hud.json`, at the repository's root.
2. Set `GITHUB_REPO` and `GITHUB_TOKEN`, so the agent can push a branch and open a draft PR.
3. Set `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`.
4. Set `SENTRY_ORG` and `SENTRY_PROJECT`, then run `pnpm --filter @oncall-hud/server sentry:setup`. It creates the integration and the alert in your Sentry project.
5. Add Slack, Notion and Deepgram if you want the team updates, the runbooks and post-mortems, and voice.
6. For more services, list their repositories in `GITHUB_REPO` after the first, such as `acme/checkout-api,acme/orders-api`. Each takes the incidents of the Sentry project with its name.
7. Start it with `pnpm --filter @oncall-hud/server start`.

[Setup](docs/setup.md#your-own-project-and-sentry) has each step in full. I've only run the server live against the two demo repositories, so treat a first run on your own project as a trial.

## On your glasses

The plugin holds no server address. You run your own server, and your glasses reach it over your own [Tailscale](https://tailscale.com) network, so the server stays off the public internet.

1. On the server's machine, share the server inside your tailnet:

   ```
   tailscale serve --bg 8787
   ```

2. Turn Tailscale on on your phone and open OnCall HUD in the Even Realities app.
3. On the phone, enter the machine's Tailscale name, such as `my-server.my-tailnet.ts.net`.
4. Approve the pairing code the lens shows, at `/owner` on the same address or with `pnpm --filter @oncall-hud/server pair <code> --name "My G2"`.

[Setup](docs/setup.md#reaching-the-server-from-the-glasses) has the details, including a server that isn't on Tailscale.

Version 0.2.3 is on Even Hub as a beta, which only invited testers can install. It hasn't been through the review for the public store yet; [Publishing](docs/publishing.md) has the remaining steps. The same build is in [`release/oncall-hud-0.2.3.ehpk`](release/oncall-hud-0.2.3.ehpk).

The plugin has run on G2 glasses, up to version 0.2.3. It paired over Tailscale and took a live crash in each of the two demo services from a dark lens to the alert, through a change spoken into the glasses' microphone, to the hold that merged the fix. The merge commits name the glasses: [`checkout-api`](https://github.com/Om-Alve/checkout-api-demo/commit/871d99209b46f1f693da1fc6b3d26e83bf0d1f7c) and [`inventory-api`](https://github.com/Om-Alve/inventory-api-demo/commit/35352f5812256e33bbf9f3d109b26b3227a7bc85). It stayed on the lens with the phone locked. [Limitations](docs/limits.md) says what I haven't measured there.

## On your phone

Even Hub runs one app at a time, so the plugin can be closed when a crash comes in. The server also serves a page at `/oncall` for that. It shows the same incidents as the lens, with the whole diff the lens shows six lines at a time, and it takes the same decisions.

1. Open `https://my-server.my-tailnet.ts.net/oncall` in the phone's browser, with Tailscale on.
2. Approve the pairing code it shows, as for the glasses, with a name such as `"Om's phone"`.
3. Set `SERVER_URL` to the server's address. The Slack message that says a fix is ready then links to the incident on the page, and says so when no paired device is connected.

You hold a button for 2 seconds to merge, and the same 3-second undo follows. You can also reject, or type a change for the agent. The merge commit names the phone.

[Setup](docs/setup.md#the-phone-page) has the details.

## Safety

The agent proposes a fix and you decide what happens to it.

- The agent can read, search and edit the files of a checkout, run the tests and submit. It has no shell or network access, and all it can do is open draft PRs.
- It can't submit a fix unless every test passed after its last edit.
- Nothing merges without a 2-second hold on paired glasses or a paired phone, and only the exact commit that was tested gets merged.

> [!WARNING]
> The test run is not sandboxed. Only point the server at a repository whose `main` you trust.

[Safety model](docs/safety-model.md) has every rule and the file that enforces it.

## Docs

- [Setup](docs/setup.md) covers your own project and Sentry, the environment variables, the live services, the GitHub App, connecting and pairing the glasses, the phone page and packaging the plugin.
- [Running](docs/running.md) covers fake mode, the simulator scenarios, the live demo and its control panel.
- [Architecture](docs/architecture.md) has the full flow, the code layout, the incident state machine and the timings.
- [Safety model](docs/safety-model.md) lists what the code enforces, and explains the per-repository policy file.
- [Testing](docs/testing.md) says what `pnpm check` runs.
- [Publishing](docs/publishing.md) covers the Even Hub upload, the beta test and the review.
- [Limitations](docs/limits.md) lists what I haven't measured on hardware, and what I'd like Even Hub to add.
- [Even Hub notes](docs/even-hub-notes.md) is what I learned about the simulator and the SDK, for anyone else writing a plugin.

## License

[MIT](LICENSE)
