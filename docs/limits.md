# Limitations

## Hardware

Versions 0.2.2 and 0.2.3 have run on G2 glasses, installed from the Even Hub beta with an Android phone. Each paired with a server over Tailscale, showed standby, and took a live incident to the end with the temple touch: the alert, the incident card with its error-rate graph, the diff, a change spoken into the glasses' microphone, the 2-second hold and the merge on GitHub, whose commit names the glasses. The plugin stayed on the lens with the phone locked. With 0.2.3 the lens was dark on standby, showed its line on a tap, and lit up by itself for a crash in `inventory-api`, whose fix merged on that service's own repository.

I've left the plugin open with the phone locked for long stretches, and it was still on the lens afterwards. I haven't tried the R1 ring or measured the Bluetooth latency between the phone and the glasses. I haven't measured battery use either: standby lights no pixels, but the plugin, the phone's connection to the server and Bluetooth stay up so that an alert can arrive. The rest of the development ran on the Even Hub simulator, version 0.9.5.

[Even Hub notes](even-hub-notes.md) marks with ☆ each simulator behaviour that may differ on hardware.

The published build reaches a server over Tailscale through a wildcard entry in its network whitelist, `https://*.ts.net`. Even's docs say wildcards aren't supported, but the entry works: on the phone, version 0.2.2 reached a server at `https://<machine>.<tailnet>.ts.net:8787`, typed into the address form. I haven't tried an address on the default port from a phone.

## The phone page

The page at `/oncall` takes the same decisions as the lens, with these limits:

- Its policy allows the WebSocket through `connect-src 'self'`. Safari before 15.4 didn't match `wss:` with `'self'`, so the page wouldn't connect there.
- The page sends no notification. With the plugin closed, the alert reaches the phone as Slack's push for the mention in `ONCALL_HANDLE`.
- The server can't tell glasses from a phone. A Slack message says `No glasses are connected` only when no paired device has a socket open, so a phone page left open hides that line.
- A typed change isn't stamped with the device that sent it, as a spoken one isn't.
- The diff is the lens's: at most 120 lines, in the characters the lens can draw. The PR on GitHub has the whole of it.

## GitHub

Two paths have only run against the fake GitHub in the tests, never against GitHub itself. One is `ACCEPT_MODE=ready`, where the server marks the PR ready and waits for someone to merge it. The other is authenticating as a GitHub App instead of with a personal token.

## The test run

The agent's test run is not sandboxed. See [Safety model](safety-model.md#the-test-run-is-not-sandboxed).

## What Even Hub could add

I'd like Even Hub to add these. Each one would close a gap the plugin works around today.

1. A push-to-launch or critical alert overlay API, with explicit user opt-in, so a P1 alert can wake the lens while the plugin isn't in the foreground. Without it the plugin has to stay open, or the engineer opens it from the Slack notification the glasses mirror, or decides on [the phone page](setup.md#the-phone-page).
2. A haptic pulse on the R1 ring for a critical alert and for the end of the safety hold.
3. A dashboard status pill (`ALL GREEN` or `1 P1 ACTIVE`) you can see when you tilt your head up.
