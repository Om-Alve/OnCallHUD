# Testing

`pnpm check` runs the typecheck, the lint and the tests, with no network. Wherever the system allows it, the tests run end to end. To run the simulator scenarios and the live demo, see [Running](running.md).

- `apps/server/src/server.test.ts` posts a signed Sentry webhook to a real server and follows the incident to `resolved` over a real WebSocket. It writes what it saw to `artifacts/server/crash-to-resolved.json`.
- `apps/server/src/server.test.ts` also covers the phone page: its policy names the script it serves, a phone paired through the real routes accepts with the PR head its view shows, and the merge names the phone. `apps/server/src/oncall-view.test.ts` checks that view in every phase. The page's own script (`oncall-client.js`) is only checked for syntax there. I drove it by hand in headless Chrome, and that run isn't part of `pnpm check`.
- `apps/server/src/incident-service.test.ts` runs the whole board against the fake adapters, with every restart rule.
- `apps/server/src/fixer/claude-workshop.test.ts` and `repositories.test.ts` run the workshop against local git repositories and real test runners, with a scripted model.
- `apps/server/src/demo-stack.test.ts` starts the demo stack's real processes. You need to run `npm ci` in `demo/checkout-api` and in `demo/inventory-api` first, or it's skipped.
- The simulator scenarios (`pnpm sim:screens`, `sim:e2e`, `sim:pair` and the others in [Running](running.md#simulator-scenarios)) drive the plugin on the simulator lens and save a screenshot of each step in `artifacts/sim/`.
- `pnpm --filter @oncall-hud/server agent:smoke` is a manual run, outside `pnpm check`. It runs the real diagnosis with the real model on a local copy of the demo repository and writes `artifacts/agent/smoke.json`. With `--crash currency` it takes the crash whose cause is outside the stack trace. You need the Claude credentials for it.

The rest are unit tests, each guarding one rule the end-to-end runs can't reach, such as a refused state transition, a `submit` rule, a protected path or a token check.
