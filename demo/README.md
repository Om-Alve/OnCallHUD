# demo

Services that OnCall HUD watches in the live demo. They are not pnpm workspace members: each one
stands alone with its own `package.json` and npm lockfile, because it is pushed to its own GitHub
repository.

- `checkout-api` is the crash target. Checking out an empty cart crashes version 2.14.3 with a
  `TypeError` that Sentry reports and the remediation agent fixes.
  - `scripts/prove-bug.mjs` reproduces the crash and prints the failing frame.
  - `scripts/build-history.sh <remote> <branch>` force-pushes a fixed two-commit history (2.14.2,
    then the 2.14.3 commit that adds the bug) to the demo repository. It needs `DEMO_REPO_GUARD`
    set to a string the remote URL contains. The `scripts/` directory is not part of that history.
  - `.oncall-hud.json` tells the agent how to work in this repository: the install and test
    commands, how to count the tests from the output, the paths it may not edit and how large a
    fix may be. It is part of the pushed history, so the agent reads it from `main`.
