# The lens renderer

`LensView` draws a plugin `Page` the way the Even Hub simulator 0.9.5 draws the G2's lens. On
the references in `docs/images/` and `artifacts/sim/` made from the same data, the result is the
same picture pixel for pixel (`node scripts/lens-check.mjs`).

- `draw.ts`: `rasterize(page)` composites the containers into a 576 x 288 grey framebuffer as
  LVGL does; `drawPage(ctx, page, { glow })` paints it as green light on a transparent canvas of
  any size. No React.
- `font.ts`, `font-data.ts`: the lens font and LVGL's text layout (advances, kerning, wrapping).
- `samples.ts`: real pages from the plugin's reducer and screens, at a fixed clock.

## What the simulator does, as measured

- **Ink.** Every lit pixel is pure green (`#00ff00`); brightness is alpha. The framebuffer is 4
  bits a pixel, and level L shows at alpha `0 96 131 157 179 197 214 230 244 255 ...` (level 9
  and above are full).
- **Text brightness** 0-4 draws in grey level 2, 4, 5, 7 or 9. Antialiased glyph edges mix as
  LVGL does, `(grey x opacity) >> 8`.
- **Images**: a grey pixel g shows at level `g >> 4`. **Borders**: `borderColor` is a 4-bit level.
- **Text**: line height 27, baseline 22 px below the line's top, no inset unless the container
  has a frame (then border width plus padding). Glyphs are clipped to the container box.

## The font

The simulator has no font file. Its fonts are LVGL bitmap fonts compiled into the binary: a
Latin face (cap height 16 px, 1 px strokes, 4 bits a pixel with only full and empty pixels used),
then a symbol face (`$ √ × → ← ↑ ° ± ≥`), then a CJK face that holds the geometric shapes and box
drawing (`▶ ● ○ ▲ ▼ ■ □ █ ▁ ─`, antialiased), then emoji. The backtick is in none of them and
draws as a 15 px gap. `extract-font.py` reads the glyphs this site needs (ASCII and the plugin's
`LENS_SYMBOLS`) with their advances and class kerning out of the simulator binary into
`font-data.ts`; nothing else is taken from it. Its npm package (`@evenrealities/evenhub-simulator`
and the platform binaries) is published under the MIT license.

Because the glyphs are the lens's own, text is placed at the lens's real advances (with kerning),
not at the rounded-up widths in `apps/plugin/src/text.ts`; those only decide where the plugin
breaks lines, and they stay wider than the real text.

## Not modelled

The scrollbar the simulator draws when a container's text overflows (the plugin sizes every
container so that it never does), list containers, and the system overlay.
