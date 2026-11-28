# demo

These are the services OnCall HUD watches in the live demo. They aren't pnpm workspace members.
Each one stands alone with its own `package.json` and npm lockfile, because it's pushed to its own
GitHub repository.

- `checkout-api` is the crash target. Version 2.14.3 has two crashes, each a `TypeError` that
  Sentry reports as its own issue and the remediation agent fixes. One happens when you check out
  an empty cart (`firstItemPromotion` in `src/checkout.ts`), the other when you set the quantity
  of a SKU the cart doesn't hold (`CartStore.setQuantity` in `src/carts.ts`).
  - `scripts/prove-bug.mjs [checkout | cart-quantity]` reproduces a crash and prints the failing
    frame.
  - `scripts/build-history.sh <remote> <branch>` force-pushes a fixed four-commit history to the
    demo repository. It starts at 2.14.2, then adds the quantity update that brings in the second
    crash, then the first-item promotion that brings in the first, and ends with the 2.14.3
    version bump on its own, so reverting either feature leaves the release alone. The patches
    are in `scripts/history/`. The script needs `DEMO_REPO_GUARD` set to a string the remote URL
    contains. The `scripts/` directory isn't part of that history.
  - `.oncall-hud.json` tells the agent how to work in this repository: the install and test
    commands, how to count the tests from the output, the paths it may not edit and how large a
    fix may be. It's part of the pushed history, so the agent reads it from `main`.
- `inventory-api` keeps stock levels and reservations. Version 1.8.0 has one crash, a `RangeError`
  in `Inventory.reserveStock` (`src/inventory.ts`) when a request reserves a negative quantity,
  which `src/validation.ts` lets through.
  - `scripts/build-history.sh <remote> <branch>` force-pushes a fixed three-commit history to its
    repository: 1.7.4, then the commit that lets a request reserve several units and brings in
    the crash, then the 1.8.0 version bump on its own.
  - `.oncall-hud.json` is its policy file, as in `checkout-api`.
