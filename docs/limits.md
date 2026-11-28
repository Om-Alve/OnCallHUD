# Limitations

## Hardware

I've only run OnCall HUD on the Even Hub simulator, version 0.9.5. It hasn't run on G2 glasses or with an R1 ring, so I don't know yet how much Bluetooth latency there is between the phone and the glasses, how long the phone keeps the plugin alive while it's locked, or how the hardware's image limits affect the sparkline.

[Even Hub notes](even-hub-notes.md) marks with ☆ each simulator behaviour that may differ on hardware.

The published build reaches a server over Tailscale through a wildcard entry in its network whitelist, `https://*.ts.net`. Even's docs say wildcards aren't supported, though published apps use them, and the simulator has no whitelist, so I haven't seen this entry work. The address form on the phone page hasn't been typed into in the simulator either, whose automation can't reach that page. [Publishing](publishing.md#what-is-not-confirmed) has the details.

## GitHub

Three paths have only run against the fake GitHub in the tests, never against GitHub itself. One is `ACCEPT_MODE=ready`, where the server marks the PR ready and waits for someone to merge it. Another is authenticating as a GitHub App instead of with a personal token. The third is more than one repository on a server (`MORE_REPOS`): the tests run two fake repositories side by side, and the live runs used one.

## The test run

The agent's test run is not sandboxed. See [Safety model](safety-model.md#the-test-run-is-not-sandboxed).

## What Even Hub could add

I'd like Even Hub to add these. Each one would close a gap the plugin works around today.

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin isn't in the foreground. Without it the plugin has to stay open, or the engineer opens it from the Slack notification the glasses mirror.
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) you can see when you tilt your head up.
