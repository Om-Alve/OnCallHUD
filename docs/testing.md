# Testing

This page covers what `pnpm check` runs and how the tests are split between end-to-end runs and unit tests. For an overview of the project, see the [README](../README.md). To run the simulator scenarios and the live demo, see [Running](running.md).

`pnpm check` runs the typecheck, the lint and the tests, with no network. The tests are end to end wherever the system allows it.

- `apps/server/src/server.test.ts` posts a signed Sentry webhook to a real server and follows the incident to `resolved` over a real WebSocket. It writes what it saw to `artifacts/server/crash-to-resolved.json`.
- `apps/server/src/incident-service.test.ts` runs the whole board against the fake adapters, with every restart rule.
- `apps/server/src/fixer/claude-workshop.test.ts` and `repositories.test.ts` run the workshop against local git repositories and real test runners, with a scripted model.
- `apps/server/src/demo-stack.test.ts` starts the demo stack's real processes. It needs `(cd demo/checkout-api && npm ci)` first and is skipped without it.
- The simulator scenarios (`pnpm sim:screens`, `sim:e2e`, `sim:pair` and the others in [Running](running.md#simulator-scenarios)) drive the plugin on the simulator lens and save a screenshot of each step in `artifacts/sim/`.
- `pnpm --filter @oncall-hud/server agent:smoke` is a manual run, outside `pnpm check`. It runs the real diagnosis with the real model on a local copy of the demo repository and writes `artifacts/agent/smoke.json`. It needs the Claude credentials.

The remaining unit tests each guard one rule that the end-to-end runs cannot reach, such as a refused state transition, a `submit` rule, a protected path or a token check.
