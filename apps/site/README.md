# The site

The landing page at https://oncallhud.omalve.com, with a simulator of the glasses in it. You crash a demo service with a button, the alert reaches a pair of G2 glasses on the page, and you approve the fix with the ring.

## What runs in the simulator

The simulator runs the project's own code in your browser, and nothing leaves the page.

- The server side is the real `IncidentService` from `apps/server`, with the fake adapters the tests use: a scripted agent, a fake repository, and fake Slack, Notion, Sentry and transcription. The fake agent tells one story for each service, so the fixes it writes are sample data.
- The glasses side is the plugin's real reducer and screens from `apps/plugin`.
- The lens is drawn on a canvas by `src/lens`. It matches the Even Hub simulator's screenshots pixel for pixel on the same data. [`src/lens/README.md`](src/lens/README.md) has the measurements.
- The simulator's microphone is a text box, and the recording it sends is silence of the right length.
- The watch after a merge is 10 seconds here. On the real server it's 5 minutes by default.

`src/sim` wires the two sides together in the page. A few Node modules that the server's code loads are replaced by small stand-ins in `src/sim/shims`.

## Run it

Run these from `apps/site`, after `pnpm install` at the repository's root.

```
pnpm dev        # the site on http://127.0.0.1:5300
pnpm build      # writes dist/
pnpm preview    # serves dist/
```

`pnpm check` at the root covers the site: its typecheck, the lint, and `src/sim/demo.test.ts`, which plays whole incidents through the simulation.

Three scripts check the site in headless Chromium. The first time, run `pnpm exec playwright install chromium-headless-shell`.

| Script | Checks |
| --- | --- |
| `node scripts/demo-check.mjs [url]` | Plays the console in a real browser: a crash, a voice tweak, the 2-second hold, the merge, a rollback, a reject, offline and reset. It fails on any console error. The URL defaults to the console's sandbox on port 5313, so pass the site's address, such as `http://127.0.0.1:5300/`. |
| `node scripts/sim-check.mjs` | Plays one incident on the dev server and on a production build, which is what proves the stand-ins for Node work in a browser. |
| `node scripts/lens-check.mjs` | Compares the lens renderer with the simulator's screenshots in `docs/images/` and `artifacts/sim/`. |

[DESIGN.md](DESIGN.md) has the rules the page was designed to.

## Deploy

The site is static files on Cloudflare, with no Worker code. `wrangler.jsonc` names the Worker and its domain.

```
pnpm run deploy     # builds, then runs wrangler deploy
```

You need to be logged in to Cloudflare with `npx wrangler login`.

## Images and the lens typeface

> [!NOTE]
> The repository's MIT license doesn't cover the files in this section. They belong to Even Realities.

The pictures of the G2 glasses and the R1 ring under `public/media/even/` are Even Realities' own product images, from evenrealities.com. They're used here to present an entry in Even Realities' hackathon for the G2.

| File | Source |
| --- | --- |
| `g2-front.webp`, and the crops of it in `hero/` | `https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-a-smart-glasses-front-view-closed-grey.png` |
| `r1-ring.webp` | `https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-r1-smart-ring-side-angle-view.png` |
| `g2-display-module.webp` | `https://cdn.sanity.io/images/wfyhg2qw/production/895e890729aa8d708c4de3f172d0ab9f8e56337d-5600x4000.jpg` |

The lens's typeface is in `src/lens/font-data.ts`. Its glyphs were read out of the Even Hub simulator, `@evenrealities/evenhub-simulator` 0.9.5, with `src/lens/extract-font.py`. The typeface is Even Realities'.

The posters and the stills under `public/media/film/` are from the project's own two films.
