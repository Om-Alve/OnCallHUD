# Even Hub notes (simulator 0.9.5, SDK 0.0.16)

These notes cover how the Even Hub SDK, the simulator and the `evenhub` CLI behave, and much of it isn't in the vendor docs. They come from experiments with SDK 0.0.16 on simulator 0.9.5, on macOS.

The simulator README warns that it "re-implements drawing logic", that list focus positioning "can vary", that image processing is faster and size limits are not enforced, and that status events are not emitted. Everything on this page is simulator behaviour. An item marked ☆ has not been checked on hardware and may differ there.

## Layout

- **An image beside text and a capturing container works.** A 288x144 image at (0,44), four text containers, and a capturing list or text menu at (300,164) all render together.
- The startup page and every rebuild draw an image container as empty until `updateImageRawData` arrives.

### Container budget

- The SDK README limits a page to 12 containers and **8 text containers**.
- Brightness is per container, so anything that needs its own brightness needs its own container.

## Image data

| Data passed as `imageData` | Result | Time |
| --- | --- | --- |
| `Array.from(renderSparkline(s))` (raw Gray8, 41472 numbers) | success | 6–7 ms |
| `renderSparkline(s)` as `Uint8Array` | success | 4–5 ms |
| `Array.from(encodeGrayPng(...))` (41684 bytes) | success | 8–10 ms |
| packed Gray4, two pixels per byte (20736 bytes) | success | 3 ms |

- All four draw the same 288x144 sparkline. Use raw Gray8 as `number[]`, the form the SDK docs recommend. It's also what the plugin's `GlassDriver` sends. The simulator does not enforce the hardware's image constraints (README) ☆.
- **The image survives `textContainerUpgrade`** on another container of the same page.
- **The image does not survive `rebuildPageContainer`**, even when the layout is identical. The plot disappears, so resend it after every rebuild. `GlassDriver` resends every image after create and rebuild.
- To keep an image from blinking out, change text with `textContainerUpgrade` and avoid rebuilds.

## Input

### List container vs text container

Events seen for each input on a capturing container:

| Input | Capturing list | Capturing text container |
| --- | --- | --- |
| up / down | **no event at all**, though the native highlight moves | `textEvent` with `eventType` 1 (up) or 2 (down) |
| click | `listEvent {containerID, containerName, currentSelectItemIndex: 1}`, with **no `eventType`** | `sysEvent {eventSource: 1}`, with **no `eventType`** and no container |
| double_click | `sysEvent {eventType: 3, eventSource: 1}` | the same |

- `eventType` 0 (CLICK) and index 0 are protobuf defaults and are omitted from the payload. A missing `eventType` means click, and a missing `currentSelectItemIndex` means item 0. `apps/plugin/src/input.ts` normalizes the click case, and `apps/plugin/src/input.test.ts` pins these payloads.
- You can't set the list's selection, because `ListItemContainerProperty` has no selected-index field. After `rebuildPageContainer` the highlight resets to item 0, and a click then reports no index, which means 0.
- The list draws a rounded border around the selected row and dims the others. A text menu is a plain `>` with three lines at the 27 px pitch, which works but looks plainer.
- A cursor move in a text menu (`textContainerUpgrade` on the menu) takes 0–1 ms and leaves an image on the page in place.
- **Recommendation: a text container that captures events and draws its own `>` cursor.** The app sees every up and down, owns the cursor, and keeps it across rebuilds. With a list, the app cannot know what is highlighted until a tap, and a rebuild silently moves the highlight to item 0. That is the wrong failure for an approval gate, and the README says list focus behaviour differs on hardware ☆. To use a list anyway, keep the layout fixed so the page never rebuilds while the list is shown.

### The event-capturing container

- Input is ignored while no container captures events (README). Every page needs exactly one capturing container, including transient ones.
- **A capturing text container with empty content receives no scroll events at all**, and neither does a 1 px high container holding one space. Clicks and the rest are unchecked in that state. A container with any text and room for a line receives them.
- **The capturing container's text sometimes shifts** by about 10 px (down after down-down-up, up after six downs), sometimes with a scrollbar, even when its one line fits. It does not happen on a fresh page, with rapid input, or with patches on other containers, so the trigger is some earlier history on the page. It is a simulator rendering quirk until hardware says otherwise ☆.
- The plugin's screens work around this by giving input a container of its own. It sits in the right margin (x 562, 14 × 288) and holds one space, so there's nothing visible to shift.

### Ring and temple input

- The simulator reports ring input as temple events.
- The simulator sometimes hands a ring press to the plugin a few hundred ms late, and then holds up its timers, so the plugin also completes an accept hold on a release that comes after 2 s, not only on the tick at 2 s.

### Long press

- `long_press` → `sysEvent {eventType: 9}`, and `long_press_release` → `sysEvent {eventType: 10}`. This is the same whether a list or a text container captures.
- There is no `eventSource` on these, although the README says the simulator hardcodes 1 ☆, and no container fields.
- A 2.2 s hold arrives 2203 ms apart (list) and 2202 ms apart (text), measured by `performance.now()` on receipt. **A 2-second hold is measurable.** Timestamp `hold_start` and `hold_end` in the input adapter, or start a 2 s timer on `hold_start` and cancel it on `hold_end`. The SDK does not send the duration.
- Measured end to end, with a timer firing exactly at the 2 s threshold (and 100 ms frames for a progress bar before it), the server receives the resulting command 2006–2009 ms after `long_press`.

## Call timings and flicker

| Call | Time on simulator |
| --- | --- |
| `createStartUpPageContainer` (6 containers) | 3–5 ms |
| `rebuildPageContainer` (2–6 containers) | median 1 ms, max 5 ms |
| `textContainerUpgrade` | 0–1 ms |
| `updateImageRawData` 288x144 | 3–10 ms, by format (table above) |

- A screenshot taken right after create and after rebuild (about 200 ms later, limited by console polling) is byte-identical to one taken 600 ms later. No intermediate frame is visible at that resolution.
- The only visible flicker is the image vanishing on rebuild until it is resent. On hardware every call crosses BLE and image processing is slower (README) ☆, so expect that gap to be visible there.
- Redrawing a bar every 100 ms with `textContainerUpgrade` on two containers shows no visible lag on the simulator ☆. BLE on hardware will be slower. The plugin's undo countdown is driven by `undoDeadline`, so a slow frame never stretches the window.

## Text

### Glyphs

- **Render:** `·` `•` `●` `○` `√` `×` `▲` `▼` `▶` `↑` `→` `←` `»` `›` `…` `—` `–` `°` `±` `≥`, box drawing `─ │ ┌ ┐ └ ┘ ├ ┼ ━`, blocks `▁ ▄ █ ■ □ ◆`, and all ASCII.
- **Blank (no glyph, a gap):** `✓` `✔` `✗` `►` `⟳` `↻` `▪` `❌` `🚨` `⚠` `⚡` `⏳`. `✅` renders as a placeholder box.
- The backtick `` ` `` also draws as a gap, although it is ASCII: a template literal in a diff shows as `console.warn( firstItemPromotion: …`.
- Box-drawing verticals render dimmer than text and do not join across lines (27 px pitch, shorter glyphs), so they cannot draw frames. For borders use container `borderWidth`/`borderRadius`. A text container 1 px high with `borderWidth: 1` makes a clean horizontal rule.
- A safe set: `·` separators, `●`/`○` status lamps, `√` for test-pass ("Tests 18/18 √"), `×` for fail and reject, `▲` for rising error rate, `→` instead of `->`, `…` for truncation, `>` or `▶` for the cursor. Replace `✓` with `√` and `⟳` with `…` or `▶`.

### Font metrics

- Line pitch is 27 px. Cap height is about 15 px, and the first line's caps start 6 px below the container top. There is no left inset.
- Advance widths: digits about 11.5 px, `M` about 12.7 px, `i` about 5 px. Spaces are narrow, so runs of spaces do not align columns.
- A full-width line holds about 50 digits. A 268 px right-hand panel holds about 24–28 characters.
- Text wraps at the container width. Overflowing lines are clipped, and a 4 px scrollbar appears at the container's right edge (x 566–569). Size containers to whole lines (27 px each plus about 8 px) so no scrollbar appears.

### Glyph widths

Advance widths in px, measured by drawing each character 20 times (`apps/plugin/src/text.ts` holds the full table, rounded up):

| Glyphs | Width |
| --- | --- |
| space | about 5 |
| `i l . , : ; ' \| ! ·` | 4–5 |
| `f r t ( ) [ ] 1` | 6–7.5 |
| most lowercase | 10–11.5 |
| most uppercase, digits | 10–12.5 |
| `m w M W` | 15–16.5 |
| `→ @` | 17.5 |
| `▶ ● ○ ■ □ ▲ █ ▁ ━ ─` | 20.5 |

- Five spaces are as wide as `▶ `, so a menu that swaps `▶ ` for five spaces keeps its items still when the cursor moves.
- `█` cells with a `▁` track make a clean progress bar, and `■`/`□` read well as checkboxes.
- Text wraps by these widths, so `apps/plugin/src/text.ts` breaks lines itself (balanced, preferring a break after `→`, `·`, `,` or `:`) and sizes every line below the container width. The lens never wraps a line on its own.

### Text brightness

- `textColor` works on `createStartUpPageContainer`/`rebuildPageContainer` and on `textContainerUpgrade`, so brightness changes need no rebuild. Peak green measured per level: 0 → 131, 1 → 179, 2 → 197, 3 → 230, 4 → 255. Level 0 is still clearly visible, and neighbouring levels are close, so brightness only separates two or three tiers ☆. The plugin's screens use 4 for content, 2 or 3 for labels and secondary lines, and 1 for gesture hints.
- The lens has one colour, so the plugin's diff screen marks lines three ways: a gutter with `■`, `+` and `-`, and three brightness levels (headings and added lines brightest, context dimmer, removed lines dimmest).

## Lifecycle

- **`context_menu` opens a system panel** on the left half of the lens (x 0–228). With no `menuObject` registered the panel is empty, and it stays open over the app until a double click closes it.
- Opening the panel sends `sysEvent {eventType: 4}` (FOREGROUND_ENTER). Closing it sends `eventType: 5` (FOREGROUND_EXIT), and the app does not see that double click. So the simulator uses "foreground" for the system layer: `FOREGROUND_ENTER` arrives when a system overlay opens over the app, and `FOREGROUND_EXIT` when it closes ☆.
- The plugin therefore hydrates on both `FOREGROUND_ENTER` and `FOREGROUND_EXIT` and closes its socket only on `SYSTEM_EXIT` and `ABNORMAL_EXIT` (`apps/plugin/src/input.ts`, `apps/plugin/src/reduce.ts`).
- **`shutDownPageContainer(1)` clears the lens immediately on the simulator**, with no confirmation, and no SYSTEM_EXIT or ABNORMAL_EXIT event reaches the page afterwards. The README describes mode 1 as letting the foreground layer ask the user ☆. Don't rely on an exit event to close the socket on the simulator.

## Storage

- `bridge.setLocalStorage` answers `true`, and `getLocalStorage` reads the value back while the same simulator process runs. After the simulator process is killed and launched again on the same URL, `getLocalStorage` returns `""` for every key. The simulator keeps bridge storage only as long as its process runs ☆.
- The WebView's own `window.localStorage` and cookies for the page origin survive a relaunch.
- The plugin therefore writes each snapshot to both stores under `oncall-hud.snapshot` and restores the copy with the later `savedAt`. On the simulator the copy that survives is always the WebView's. Whether bridge storage survives a WebView restart on a phone is not known ☆.
- The plugin's device token is stored the same way, under `oncall-hud.device`, with the server's origin.
- A `localStorage` value set less than about a second before the simulator is killed can be missing after the relaunch, while a value set 2 s before survives. Whether a phone loses a value the same way is not known ☆.

## Audio

- `audioControl(true, AudioInputSource.Glasses)` after the startup page exists delivers `audioEvent.audioPcm` as 3200 bytes (100 ms) per event. The bridge carries it as a JSON number array, which the SDK turns into a `Uint8Array`.
- With a muted microphone the first chunk arrives about 200 ms after `audioControl(true)`, so a 1.50 s hold produces 1.30 s of PCM. With a live microphone the first chunk arrives about 300 ms after the microphone opens. Hardware latency is unknown ☆.
- The simulator records from `--aid <device>` or the system default (`--list-audio-input-devices`). A Bluetooth headset as the default can deliver room noise (about -64 dBFS) one time and all-zero PCM the next, then disappear from the list. A MacBook's built-in microphone delivers all-zero PCM with the lid closed, which is what macOS gives in that state.
- The simulator shows no microphone permission dialog.

## Simulator and tooling

- Glasses screenshots are RGBA PNGs with a transparent background and green ink. Composite them on black before judging contrast.
- The simulator's node launcher spawns the native binary as a child. Killing only the launcher leaves the app running and its `--automation-port` still held, so kill the process group (`detached: true` with `process.kill(-pid)`).
- `evenhub-simulator` rejects non-http(s) target URLs (`data:` fails with "invalid URL format").
- The automation API's `GET /api/console` returns every entry since start. `?since_id=N` works, and ids keep increasing. Bridge calls also log `[Simulator] Flutter Bridge intercepted`, so filter by prefix.
- The SDK wraps `setTimeout`/`setInterval`, which shows up as "[ShadowTimers]" lines in the console. Timers work, and 0.0.16 fixed callbacks firing twice.

## Packaging

- `evenhub pack` (CLI 0.2.0) needs no login. It asks the npm registry for the SDK's `minAppVersion`. With the registry unreachable it warns and uses its bundled map (SDK 0.0.16 → `min_app_version` 2.2.10), so packing works offline.
- The CLI treats whitelist entries as plain strings. Whether the host also needs a `wss://` entry for the socket is not known ☆, so the plugin lists both, and with both the socket connects on a phone.
- Even's docs say a whitelist entry must be a full origin and that wildcards aren't supported. Published apps use them all the same: Pane's only entries are `https://*.ts.net:8443` and `wss://*.ts.net:8443`, and it installs from Even Hub. The plugin's published build relies on `https://*.ts.net` in the same way, and it works on a phone: version 0.2.2 reached `https://<machine>.<tailnet>.ts.net:8787`.
- The Even Hub review rejects a build whose bundle mentions a URL outside the whitelist ("your bundle references some URLs that aren't in your network.whitelist"), going by two other projects' commit histories. That includes placeholders and strings that are never requested. `pnpm plugin:pack` runs the same check (`apps/plugin/scripts/bundle-urls.ts`).
- zod puts three such strings in the bundle: two JSON Schema dialect identifiers and the scratch URL of its IPv6 check. The build writes their `//` as an escape, which leaves their values unchanged (`apps/plugin/vite.config.ts`).
- The `.ehpk` starts with the bytes `EHPK` and is not a zip. The CLI has no command to unpack it.
- `pnpm pack` is pnpm's own tarball command and wins over a script of the same name, also with `--filter`. Run a plugin script named `pack` as `pnpm --filter <package> run pack`.
