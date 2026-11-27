# OnCall HUD

**Demo video:** [On Call HUD, Even Realities Heads Up Hackathon](https://youtu.be/a02BT1VoLOs)

OnCall HUD turns a production crash into a reviewed fix that an on-call engineer approves from Even G2 glasses.

## How it works

1. A request crashes the demo app, `checkout-api`. Sentry reports the error, and the server opens an incident.
2. A Claude agent reads the stack trace and the repository, fixes the code, adds a test, runs the suite and opens a Draft PR. If the agent names the commit that introduced the bug, the server also prepares a revert of that commit.
3. The glasses show the incident on one card, with the error rate, the cause, and the fix with its test results.
4. The engineer accepts with a 2-second hold, speaks a change for the agent to make, or rejects.
5. The server merges the tested commit and watches the errors. If they continue, it offers a rollback.

[Architecture](docs/architecture.md) has the full flow, the incident state machine and the code layout.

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

## What is real

The server calls Sentry, Claude, GitHub, Notion, Slack and Deepgram for real when their credentials are set. Each one has a fake that the tests and the no-credential mode use. The glasses side runs on the Even Hub simulator 0.9.5, not on G2 hardware.

The whole flow has run against the real services, driven on the simulator lens. The crash opened an incident in 7 to 8 s and reached the lens in about 21 s. [Measured numbers](docs/measured-numbers.md) lists the runs, and [Limits](docs/limits.md) lists what was not verified.

## Safety

The agent proposes and the engineer decides. The agent has five tools and no shell or network access, and it can only open Draft PRs. Its `submit` is refused unless every test passed after its last edit. Nothing merges without a 2-second hold on paired glasses, and only the commit that was tested merges.

The test run is not sandboxed, so point the server only at a repository whose `main` you trust. [Safety model](docs/safety-model.md) lists every rule with the file that enforces it.

## Documentation

| Page | Covers |
| --- | --- |
| [Setup](docs/setup.md) | Prerequisites, environment variables, the live services, the GitHub App, pairing the glasses, packaging the plugin |
| [Running](docs/running.md) | Fake mode, the simulator scenarios, the live demo and its control panel, the ports in use |
| [Architecture](docs/architecture.md) | The full flow, the services, the code layout, the incident state machine, the adapters |
| [Safety model](docs/safety-model.md) | What the code enforces, and the repository's policy file `.oncall-hud.json` |
| [Testing](docs/testing.md) | What `pnpm check` runs, the end-to-end tests and their artifacts |
| [Measured numbers](docs/measured-numbers.md) | Timings from the live runs |
| [Limits](docs/limits.md) | Differences from `spec.md`, simulator limits, what was not verified, API requests to Even Hub |
| [Even Hub notes](docs/even-hub-notes.md) | What the simulator and the SDK do, found by experiment |
