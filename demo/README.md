# demo

Services that OnCall HUD watches in the live demo. They are not pnpm workspace members: each one
stands alone with its own `package.json` and npm lockfile, because it is pushed to its own GitHub
repository.

- `checkout-api` is the crash target. Version 2.14.3 has two crashes, each a `TypeError` that
  Sentry reports as its own issue and the remediation agent fixes: checking out an empty cart
  (`firstItemPromotion` in `src/checkout.ts`), and setting the quantity of a SKU the cart does not
  hold (`CartStore.setQuantity` in `src/carts.ts`).
  - `scripts/prove-bug.mjs [checkout | cart-quantity]` reproduces a crash and prints the failing
    frame.
  - `scripts/build-history.sh <remote> <branch>` force-pushes a fixed four-commit history to the
    demo repository: 2.14.2; the quantity update that brings in the second crash; the first-item
    promotion that brings in the first; and the 2.14.3 version bump on its own, so a revert of
    either feature leaves the release alone. The patches are in `scripts/history/`. It needs
    `DEMO_REPO_GUARD` set to a string the remote URL contains. The `scripts/` directory is not part
    of that history.
  - `.oncall-hud.json` tells the agent how to work in this repository: the install and test
    commands, how to count the tests from the output, the paths it may not edit and how large a
    fix may be. It is part of the pushed history, so the agent reads it from `main`.
