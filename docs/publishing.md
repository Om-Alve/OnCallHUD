# Publishing to Even Hub

This is how to get the plugin from this repository into the Even Hub store. The package is built here. The account, the listing and the review happen on Even's side, and some of it only in their portal.

Version 0.2.3 is uploaded and assigned to beta, and has run on glasses. No version has been through a review. The later steps come from [Even's developer docs](https://hub.evenrealities.com/docs/ship/app-submission), and the parts I couldn't confirm are in [What is not confirmed](#what-is-not-confirmed).

## What the published build is

`pnpm plugin:pack` writes `apps/plugin/pkg/oncall-hud-<version>.ehpk`. It holds no server address and no secret. Each person runs their own OnCall HUD server, shares it inside their own Tailscale network, and enters its address on their phone. [Setup](setup.md#reaching-the-server-from-the-glasses) has those steps.

The manifest is `apps/plugin/app.json`:

| Field | Value |
| --- | --- |
| `package_id` | `com.omalve.oncallhud` |
| Network whitelist | `https://*.ts.net`, `wss://*.ts.net`, and both with `:8787` |
| Permissions | `network`, `g2-microphone` |

## Upload a build

1. Log in. The CLI's login is interactive:

   ```
   apps/plugin/node_modules/.bin/evenhub login
   ```

2. Pack:

   ```
   pnpm plugin:pack
   ```

3. Upload, from `apps/plugin` so the CLI reads the package id from `app.json`. Raise `version` in `app.json` first and pack again: a version number can be uploaded once.

   ```
   cd apps/plugin
   node_modules/.bin/evenhub upload pkg/oncall-hud-<version>.ehpk -m "<what changed>"
   ```

   The app itself was created with 0.2.0, the listing text in `store/description.txt` and the icon in `store/icon.png`:

   ```
   node_modules/.bin/evenhub create pkg/oncall-hud-0.2.0.ehpk \
     --name "OnCall HUD" \
     --tagline "Fix production incidents from your glasses" \
     --description-file store/description.txt \
     --icon store/icon.png
   ```

The build arrives as a Private build. Only your own account can install it, from **Me › Apps › Private builds** in the Even Realities app.

## Test it as a beta

A Private build doesn't survive a locked phone and isn't on the glasses menu, so test the beta. It's also what the reviewer installs.

```
node_modules/.bin/evenhub testers add you@example.com   # then accept the invitation email
node_modules/.bin/evenhub promote 0.2.3 --to beta
```

Install it from **Me › Beta tester** and check these on real glasses:

1. The lens shows the setup screen, and the phone page takes your server's Tailscale address.
2. The pairing code appears, on the lens and on the phone, and the glasses connect once you approve it.
3. **Change server** on the phone returns to the address form.
4. A voice tweak records, shows what it heard and sends on a tap.
5. With the app open, lock the phone for 5 minutes. After you unlock it, the lens is where you left it.
6. A double tap on standby shows the system's exit dialog, and the phone page closes when you confirm.
7. Another app, such as Conversate, starts afterwards without restarting the glasses.

Checks 5 to 7 are the ones Even's reviewers run. Versions 0.2.2 and 0.2.3 passed checks 1, 2 and 4 on glasses, and 0.2.2 stayed on the lens with the phone locked, though I didn't time the five minutes of check 5. I haven't tried checks 3, 6 and 7 there.

## The store listing

The portal doesn't let you submit until the listing is complete.

| The listing needs | Where it is |
| --- | --- |
| Icon | `apps/plugin/store/icon.png`, a 24×24 starting point that meets Even's rules, uploaded with 0.2.0. You can redraw it on the portal's icon canvas. |
| Description | `apps/plugin/store/description.txt`, uploaded with 0.2.0 |
| Screenshots | `docs/images/lens-*.png`, 576×288 from the simulator. |
| Privacy policy | [`PRIVACY.md`](../PRIVACY.md) |
| Permission reasons | The `desc` of each permission in `app.json` |
| Developer information | Yours to fill in |

## Submit for review

In the portal's Builds tab, click the build's tag, choose **Public** and confirm. This step has no CLI command. The decision arrives by email from `noreply@evenrealities.com`, and the email only links to the portal, where the decision is.

A published version can't be changed or rolled back. A fix is a higher version, through the same review.

## What is not confirmed

- **The review of the wildcard whitelist.** Even's docs say wildcards aren't supported, but published apps rely on `*.ts.net` entries ([Even Hub notes](even-hub-notes.md#packaging)). Even Hub's server accepted them at upload, and they work on a phone. If the review refuses them, the alternative is a build per server, as before.
- **A server for the reviewer.** The app shows nothing but the setup screen without a server, and a reviewer has none. The pairing code also needs the owner's approval. Ask Even how they review an app with a self-hosted backend before you submit, or expect to give the reviewer a server and approve their code.
- **Hardware.** [Limitations](limits.md#hardware) says what has run on glasses and what hasn't.
