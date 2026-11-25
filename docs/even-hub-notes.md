# Even Hub notes (simulator 0.9.5, SDK 0.0.16)

Findings from `pnpm --filter @oncall-hud/plugin sim:probe` and `sim:standby` on macOS arm64, 2026-11-25. Timings are the range over two probe runs. Screenshots and raw results are in `artifacts/sim/` (git-ignored; rerun the scripts to regenerate them). `probe-results.json` holds every timing and event payload quoted below. The probe page is `apps/plugin/probe.html` with `src/probe/main.ts`, and it is not part of the app.

The simulator README warns that it "re-implements drawing logic", that list focus positioning "can vary", that image processing is faster and size limits are not enforced, and that status events are not emitted. Everything below is simulator behaviour. Recheck items marked ☆ on hardware.

## Running the rig

- `sim/rig.ts` boots the scripted hub, Vite on 5183 and the simulator with `--automation-port 9911`. It kills every process group in a `finally` block and on SIGINT/SIGTERM, and saves `artifacts/sim/<scenario>-console.log`.
- The hub port defaults to 8791. Set `SIM_HUB_PORT` if something else holds it. On the P4 machine a long-running `herdr-even-bridge` owns 8791, so the gate runs used `SIM_HUB_PORT=8795`.
- Scripts run on Node's built-in type stripping, through `node --import ./sim/register.ts`, not tsx. tsx pulls in esbuild, whose build script pnpm 11 blocks, and that blocked install makes every `pnpm` script fail until root `pnpm-workspace.yaml` allows or denies it.
- Glasses screenshots are RGBA with a transparent background and green ink. Composite them on black before judging contrast.

## Layout: image beside text and a capturing container

- **Works.** A 288x144 image at (0,44), four text containers, and a capturing list or text menu at (300,164) all render together. Evidence: `probe-cockpit-list.png`, `probe-cockpit-text.png`.
- The startup page and every rebuild draw an image container as empty until `updateImageRawData` arrives (`probe-cockpit-before-image.png`).

## Image data

| Data passed as `imageData` | Result | Time | Evidence |
| --- | --- | --- | --- |
| `Array.from(renderSparkline(s))` (raw Gray8, 41472 numbers) | success | 6–7 ms | `probe-image-gray8.png` |
| `renderSparkline(s)` as `Uint8Array` | success | 4–5 ms | `probe-image-gray8-u8.png` |
| `Array.from(encodeGrayPng(...))` (41684 bytes) | success | 8–10 ms | `probe-image-png.png` |
| packed Gray4, two pixels per byte (20736 bytes) | success | 3 ms | `probe-image-gray4.png` |

- All four drew the same sparkline. Use raw Gray8 as `number[]`, the form the SDK docs recommend; it is also what `GlassDriver` sends. The simulator does not enforce the hardware's image constraints (README) ☆.
- **The image survives `textContainerUpgrade`** on another container of the same page (`probe-after-upgrade.png`).
- **The image does not survive `rebuildPageContainer`**, even when the layout is identical (`probe-after-rebuild.png` shows the plot gone). Resend it after every rebuild. `GlassDriver` already resends every image after create and rebuild.
- What to do: on the cockpit, change text with `textContainerUpgrade` and avoid rebuilds, so the image never blinks out.

## Action menu: list container vs text container with a drawn cursor

Events seen for each input (`listEvents`, `textEvents` in `probe-results.json`):

| Input | Capturing list | Capturing text container |
| --- | --- | --- |
| up / down | **no event at all**; the native highlight moves | `textEvent` with `eventType` 1 (up) or 2 (down) |
| click | `listEvent {containerID, containerName, currentSelectItemIndex: 1}`, with **no `eventType`** | `sysEvent {eventSource: 1}`, with **no `eventType`** and no container |
| double_click | `sysEvent {eventType: 3, eventSource: 1}` | the same |

- `eventType` 0 (CLICK) and index 0 are protobuf defaults and are omitted from the payload. A missing `eventType` means click; a missing `currentSelectItemIndex` means item 0. `src/input.ts` normalizes the click case, and `src/input.test.ts` pins these payloads.
- The list's selection cannot be set: `ListItemContainerProperty` has no selected-index field. After `rebuildPageContainer` the highlight resets to item 0. The probe scrolled to VOICE (`probe-list-after-input.png`) and the highlight was back on ACCEPT after a rebuild (`probe-list-after-rebuild.png`), and a click then reported no index, which means 0.
- Looks: the list draws a rounded border around the selected row and dims the others, which looks good. The text menu is a plain `>` with three lines at the 27 px pitch, which is fine but plainer.
- A cursor move in the text menu (`textContainerUpgrade` on the menu) took 0–1 ms and left the image in place (`probe-text-after-input.png`).
- **Recommendation: a text container that captures events and draws its own `>` cursor.** The reducer sees every up and down, owns the cursor, and keeps it across rebuilds and incident updates. With a list, the app cannot know what is highlighted until a tap, and a rebuild silently moves the highlight to ACCEPT. That is the wrong failure for an approval gate, and the README says list focus behaviour differs on hardware ☆. If P5 wants the list's look, keep the cockpit layout fixed so it never rebuilds while the list is shown.

## Long press

- `long_press` → `sysEvent {eventType: 9}`, and `long_press_release` → `sysEvent {eventType: 10}`. This is the same whether a list or a text container captures (`listHold`, `textHold`).
- There is no `eventSource` on these, although the README says the simulator hardcodes 1 ☆, and no container fields.
- A 2.2 s hold arrived 2203 ms apart (list) and 2202 ms apart (text) measured by `performance.now()` on receipt. **A 2-second hold is measurable**: timestamp `hold_start` and `hold_end` in the input adapter, or start a 2 s timer on `hold_start` and cancel it on `hold_end`. The SDK does not send the duration.

## Call timings and flicker

| Call | Time on simulator |
| --- | --- |
| `createStartUpPageContainer` (6 containers) | 3–5 ms |
| `rebuildPageContainer` (2–6 containers) | median 1 ms, max 5 ms, 11 runs per probe |
| `textContainerUpgrade` | 0–1 ms, 6 runs per probe |
| `updateImageRawData` 288x144 | 3–10 ms, by format (table above) |

- A screenshot taken right after create and after rebuild (about 200 ms later, limited by console polling) was byte-identical to one taken 600 ms later (`probe-create-*.png`, `probe-rebuild-*.png`). No intermediate frame was visible at that resolution.
- The only visible flicker is the image vanishing on rebuild until it is resent. On hardware every call crosses BLE and image processing is slower (README) ☆, so expect that gap to be visible there.

## Glyphs (`probe-glyphs.png`)

- **Render:** `·` `•` `●` `○` `√` `×` `▲` `▼` `▶` `↑` `→` `←` `»` `›` `…` `—` `–` `°` `±` `≥`, box drawing `─ │ ┌ ┐ └ ┘ ├ ┼ ━`, blocks `▁ ▄ █ ■ □ ◆`, and all ASCII.
- **Blank (no glyph, a gap):** `✓` `✔` `✗` `►` `⟳` `↻` `▪` `❌` `🚨` `⚠` `⚡` `⏳`. `✅` renders as a placeholder box.
- Box-drawing verticals render dimmer than text and do not join across lines (27 px pitch, shorter glyphs), so they cannot draw frames. For borders use container `borderWidth`/`borderRadius`. A text container 1 px high with `borderWidth: 1` makes a clean horizontal rule (`probe-frames.png`); the standby screen uses one.
- **Safe set for the mockups:** `·` separators, `●`/`○` status lamps, `√` for test-pass ("Tests 18/18 √"), `×` for fail and reject, `▲` for rising error rate, `→` instead of `->`, `…` for truncation, `>` or `▶` for the cursor. Replace `✓` with `√` and `⟳` with `…` or `▶`.

## Font metrics (`probe-metrics.png`)

- Line pitch is 27 px. Cap height is about 15 px, and the first line's caps start 6 px below the container top. There is no left inset.
- Advance widths: digits about 11.5 px, `M` about 12.7 px, `i` about 5 px. Spaces are narrow, so runs of spaces do not align columns.
- A full-width line holds about 50 digits. A 268 px right-hand panel holds about 24–28 characters.
- Text wraps at the container width. Overflowing lines are clipped, and a 4 px scrollbar appears at the container's right edge (x 566–569 in `probe-metrics.png`). Size containers to whole lines (27 px each plus about 8 px) so no scrollbar appears.

## Other surprises

- **`context_menu` opens a system panel** on the left half of the lens (x 0–228). The panel is empty here, because no `menuObject` was registered, and it stays open over the app until a double click closes it (`probe-context-menu.png`, `probe-context-menu-after-double-click.png`). Opening it sends `sysEvent {eventType: 4}` (FOREGROUND_ENTER). Closing it sends `eventType: 5` (FOREGROUND_EXIT), and the app does not see that double click. So the simulator uses "foreground" for the system layer: ENTER means an overlay came up over the app, and EXIT means it went away. Spec section 7 and the P4 reducer assume the opposite. Hydrating on `foreground_enter` is harmless, but P13 should also hydrate on `foreground_exit`, or on both, once hardware confirms the meaning ☆.
- **`shutDownPageContainer(1)` clears the lens immediately on the simulator**, with no confirmation, and no SYSTEM_EXIT or ABNORMAL_EXIT event reaches the page afterwards (`standby-exit.png`, `sim-standby-console.log`). The README describes mode 1 as letting the foreground layer ask the user ☆. Do not rely on an exit event to close the socket on the simulator.
- The SDK wraps `setTimeout`/`setInterval` ("[ShadowTimers]" console lines; 0.0.16 fixed callbacks firing twice). Timers work, but do not be surprised by the log lines.
- The automation API's `GET /api/console` returns every entry since start. `?since_id=N` works, and ids keep increasing. Bridge calls also log `[Simulator] Flutter Bridge intercepted`, so filter by prefix.
- Input is ignored while no container captures events (README). Every page needs exactly one capturing container, including transient ones.
- The simulator's node launcher spawns the native binary as a child. Killing only the launcher leaves the app running and port 9911 held, so kill the process group (`detached: true` with `process.kill(-pid)`), as the rig does.
- `evenhub-simulator` rejects non-http(s) target URLs (`data:` fails with "invalid URL format").
