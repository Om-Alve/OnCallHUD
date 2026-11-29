# The site's design brief

The rules the site was built to, for whoever changes it next.

## What the site is

A landing page for OnCall HUD with a live simulator in it, at `oncallhud.omalve.com`. Its readers
are the judges of the Even Realities Heads Up Hackathon and on-call engineers. They should leave
having seen the product work: they crash a demo app with a button, watch the alert arrive on a
pair of G2 glasses, and merge the fix with a two-second hold.

**Design read.** A product landing page with a real, working instrument in the middle of it, for
technical readers, in a dark instrument-panel language built on the green of the G2's own lens:
Vite, React, Tailwind v4, Geist and Geist Mono, Motion.

Dials: `DESIGN_VARIANCE 7`, `MOTION_INTENSITY 6`, `VISUAL_DENSITY 4` (the demo console alone
runs denser, about 6).

## The look

- **One theme, dark.** The lens is green light on nothing, so the page is night. No light
  sections, no theme toggle.
- **One accent: lens green** (`lens`). It marks what is live or what you can act on: the lens,
  the primary button, a focus ring, a live value. It is not decoration; most of the page is
  neutral ink on near-black. No second accent, no gradients across hues, no purple, no glows on
  buttons. `alert` (a soft red) is only for a real error state.
- **The glasses are the imagery.** Official Even Realities renders of the G2 and the R1 ring
  (`src/media.ts`), stills from the project's anime short, and the lens itself, drawn live by
  the plugin's own code (`LensView`). No stock photos, no hand-drawn illustrations, no fake
  screenshots built from divs. Icons come from `@phosphor-icons/react` only (weight `regular`,
  or `bold` at small sizes); never draw an SVG icon by hand.
- **Type.** Geist for everything, Geist Mono for numbers, code, keys, timestamps and anything
  quoted from the lens or a terminal. Headlines: weight 500-600, tight tracking
  (`tracking-tight` to `tracking-tighter`), `text-4xl md:text-5xl lg:text-6xl` at most; they
  carry hierarchy by weight and colour, not by shouting. Body: `text-ink-2`, `leading-relaxed`,
  at most 65ch. No serif. Emphasis inside a headline is the same family in `text-lens` or a
  heavier weight, never a second typeface.
- **Shape.** Two radii, everywhere: `rounded-control` (8px) for buttons, inputs, keys and
  chips; `rounded-panel` (16px) for panels and media. The lens itself is a sharp rectangle.
- **Surfaces.** `ground` is the page. `surface` and `surface-2` are raised panels, used only
  when elevation means something (the console, a code block, a video). Otherwise group with
  space and a single hairline (`border-line`). No drop shadows except a soft black one under the
  glasses renders; no glassmorphism.

### Tokens (Tailwind utilities, from `src/styles.css`)

| Token | Use |
| --- | --- |
| `bg-ground` `#080b09` | the page |
| `bg-surface` `#0e1310`, `bg-surface-2` `#151c17` | raised panels, and controls on them |
| `border-line` `#1e2822`, `border-line-strong` `#2f3e34` | hairlines, control borders |
| `text-ink` `#e9f3ec` | headlines and primary text |
| `text-ink-2` `#a9b8ae` | body text |
| `text-ink-3` `#7d8f84` | captions and labels (never below 13px) |
| `text-lens` / `bg-lens` `#46ec7c`, `text-lens-ink` `#04170b` | the accent, and text on it |
| `lens-dim` `#1e8a45` | the accent at rest: a track, an inactive live mark |
| `text-alert` `#ffb4a8` | a real error only |
| `font-sans`, `font-mono`, `rounded-control`, `rounded-panel`, `ease-out-expo` | as named |

Shared pieces: `Button`, `LinkButton` and `buttonClass` in `src/ui/Button.tsx` (variants
`primary`, `secondary`, `quiet`; sizes `md`, `lg`), `Container` in `src/ui/Container.tsx` (the
one content width), `cn` in `src/ui/cn.ts`. Use them instead of restyling a button per section.
If a piece is missing, add it under `src/ui/` in a new file; don't edit the ones that exist.

## The page, top to bottom

| Section | File | Id | Layout family |
| --- | --- | --- | --- |
| Nav | `src/sections/Nav.tsx` | | one line, sticky |
| Hero | `src/sections/Hero.tsx` | `top` | words left, a close-up through one lens right, with the display alive in it |
| The live demo | `src/demo/DemoConsole.tsx` | `demo` | an instrument: the glasses and the ring, with the crashes and the activity log beside them |
| How it works | `src/sections/HowItWorks.tsx` | `how` | a large lens beside the five steps as a selectable timeline |
| The films | `src/sections/Films.tsx` | `films` | two videos of the same height, built differently, with a filmstrip |
| Proof | `src/sections/Proof.tsx` | `proof` | large measured numbers in an uneven grid |
| Safety | `src/sections/Safety.tsx` | `safety` | three rules as big type on hairlines, no cards |
| Run it | `src/sections/RunIt.tsx` | `run` | a terminal block beside the links |
| Footer | `src/sections/Footer.tsx` | | one quiet band |

`src/App.tsx` mounts these, in this order, inside one `DemoProvider`.

## Words

- Every fact, number and link comes from `src/content.ts`. Do not invent a number, a customer, a
  quote, a feature or a claim. If the page needs a fact that is not there, leave it out.
- Write the way the project's README does: short plain sentences, first person where the author
  speaks, nothing oversold. The simulator is honest about itself: the server's and the plugin's
  code are the real ones, and the agent, GitHub, Slack, Notion and Sentry are scripted fakes, the
  same ones the tests use.
- No em-dashes or en-dashes anywhere a visitor can see (use a period, a comma or a hyphen). No
  "seamless", "elevate", "unleash", "next-gen", "revolutionize".
- **No eyebrows.** There is no small label above any headline, anywhere: no uppercase tag, no
  mono kicker, no "Live demo" over the demo. A headline stands alone. No section numbers, no
  "Step 1", no version stamps, no scroll cues, no decorative dots. A dot is allowed only where it
  shows real live state, and a line of metadata carries at most one middle dot.
- **No staccato.** Every sentence a visitor reads is a whole sentence that flows. No two-beat
  slogans ("Crash a service. Fix it from the lens."), no one-word sentences ("Merged.",
  "Accepted."), no fragments standing as sentences ("Standby. Dark while all is clear."), no runs
  of three short sentences. Say it in one sentence with a verb, joined with "and", "so", "while"
  or a comma. Equally, do not swing the other way into a long run-on: guidance in the console is
  one clear sentence of at most about 18 words. A headline is a phrase without a full stop.
- One label per intent: the demo is always "Try the live demo", the repository is always
  "View on GitHub", the films are "Watch the live demo" and "Watch the anime short".
- Section headlines are at most 8 words; the paragraph under one is at most about 25 words.

## Motion

Motion says something or it is not there: an entrance that orders the eye, a state change, an
answer to an input. Use `motion/react`. Entrances are a short rise and fade
(`y: 16 -> 0`, `opacity`, 0.5-0.7 s, `ease: [0.16, 1, 0.3, 1]`), once, on entering the viewport.
Animate only `transform` and `opacity`. Everything honours `prefers-reduced-motion`
(`useReducedMotion`): no entrance travel, no loops, no pinning tricks. Never listen to `scroll`
on `window`; use Motion's `useScroll`, an IntersectionObserver or CSS scroll-driven animation.
No custom cursor, no marquee, no parallax for its own sake.

## Layout rules

- The hero fits the first screen at 1440 x 900 and at 390 x 844: headline of at most two lines on
  desktop, one sentence under it, one primary and one secondary button, and nothing else in the
  text stack, top padding of
  at most `pt-24`. Use `min-h-[100dvh]`, never `h-screen`.
- Every multi-column layout names its collapse below 768px in the same component: one column,
  `px-5`, nothing wider than the screen. Check at 390px wide; no horizontal scroll.
- Grids are CSS Grid. No three equal cards in a row. No section header with a big headline on
  the left and a small paragraph floating on the right; stack them.
- Buttons never wrap. Text on a button passes WCAG AA against it; `text-ink-3` is for labels of
  13px and up on `ground` or `surface` only.
- Every interactive thing has a visible focus ring (the base style gives one), a hover state and
  a pressed state, and works from the keyboard.

## Looking at your work

A sandbox page mounts one piece on its own: `sandbox/<name>.html` with `src/sandbox/<name>.tsx`,
served by `pnpm dev` at `/sandbox/<name>.html`. Sandboxes are not part of the build.
`node scripts/shot.mjs <url> <out.png> --width 1440 --height 900` (also `--full`, `--selector`,
`--scale 2`, `--reduced-motion`) screenshots a page with headless Chromium. Check 1440 and 390
wide before you call a change done.
