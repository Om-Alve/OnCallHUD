# Even Hub notes (simulator 0.9.5, SDK 0.0.16)

Findings from `pnpm --filter @oncall-hud/plugin sim:probe` and `sim:standby` on macOS arm64, 2026-11-25. Timings are the range over two probe runs. Screenshots and raw results were written to `artifacts/sim/` (git-ignored). `probe-results.json` held every timing and event payload quoted below. The probe was a throwaway page, `apps/plugin/probe.html` with `src/probe/main.ts`, driven by `sim/probe.ts`; it was never part of the app and has since been removed (find it at commit d621b4b).

The simulator README warns that it "re-implements drawing logic", that list focus positioning "can vary", that image processing is faster and size limits are not enforced, and that status events are not emitted. Everything below is simulator behaviour. Recheck items marked ☆ on hardware.

## Running the rig

- `sim/rig.ts` boots the scripted hub, Vite on 5183 and the simulator with `--automation-port 9911`. It kills every process group in a `finally` block and on SIGINT/SIGTERM, and saves `artifacts/sim/<scenario>-console.log`.
- The hub port defaults to 8795 (it was 8791 until P5; a long-running `herdr-even-bridge` owns 8791 on the development machine). Set `SIM_HUB_PORT` if something else holds it.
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
- The backtick `` ` `` also draws as a gap, although it is ASCII: a template literal in the PR screen's diff showed `console.warn( firstItemPromotion: …` (`artifacts/sim/live-20261126-115220-4-pr-detail-scrolled.png`, 2026-11-26).
- Box-drawing verticals render dimmer than text and do not join across lines (27 px pitch, shorter glyphs), so they cannot draw frames. For borders use container `borderWidth`/`borderRadius`. A text container 1 px high with `borderWidth: 1` makes a clean horizontal rule (`probe-frames.png`); every screen draws one under its title.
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

## P5 findings (incident screens, 2026-11-25)

From `sim:screens`, `sim:e2e` and throwaway calibration pages on simulator 0.9.5. Screens are in `artifacts/sim/screens-*.png` and `artifacts/sim/e2e-*.png`.

### Text brightness

- `textColor` works on `createStartUpPageContainer`/`rebuildPageContainer` and on `textContainerUpgrade`, so brightness changes need no rebuild. Peak green measured per level: 0 → 131, 1 → 179, 2 → 197, 3 → 230, 4 → 255. Level 0 is still clearly visible, and neighbouring levels are close, so brightness only separates two or three tiers (the screens use 4 for content, 2 or 3 for labels and secondary lines, 1 for gesture hints) ☆.
- Brightness is per container. Anything that needs its own brightness needs its own container.

### Container budget

- The SDK README limits a page to 12 containers and **8 text containers**. The cockpit uses all 8: title, input, rule, legend, cause, fix, menu, hint. The clock and connection mark moved from a status container at the top right into the hint line at the bottom right to fit.

### Glyph widths

Advance widths in px, measured by drawing each character 20 times (`src/text.ts` holds the full table, rounded up):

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
- `█` cells with a `▁` track make a clean progress bar; `■`/`□` read well as checkboxes.
- Text wraps by these widths, so `src/text.ts` breaks lines itself (balanced, preferring a break after `→`, `·`, `,` or `:`) and sizes every line below the container width; the lens never wraps a line on its own.

### The event-capturing container

- **A capturing text container with empty content receives no scroll events at all**, and neither does a 1 px high container holding one space. Clicks and the rest were not checked in that state. A container with any text and room for a line receives them.
- **The capturing container's text sometimes shifts** by about 10 px (down after down-down-up on the cockpit, up after six downs on a runbook), sometimes with a scrollbar, even when its one line fits. It happened every time in the long `sim:screens` run and never on a fresh page, with rapid input, or with patches on other containers, so the trigger is some earlier history on the page. It is a simulator rendering quirk until hardware says otherwise ☆.
- What the screens do: a container of its own captures input. It sits in the right margin (x 562, 14 × 288) and holds one space, so there is nothing visible to shift. `sim:screens` checks that the hint line starts at the same row in every screenshot.

### Timing

- A hold measured end to end: the hub received `ACCEPT_FIX` (now `ACCEPT`) 2006–2009 ms after the rig posted `long_press`, with the plugin scheduling one tick exactly at the 2 s threshold (and 100 ms frames for the bar before it).
- The undo bar redraws every 100 ms with `textContainerUpgrade` on two containers; nothing visibly lags on the simulator ☆ (BLE on hardware will be slower; the countdown is driven by `undoDeadline`, so a slow frame never stretches the window).

### Real server (`sim:e2e`)

- `apps/server` runs from source with its own `tsx` in a process group, with only `PATH`, `HOME`, `PORT`, a fresh `OWNER_SECRET`, a `STATE_FILE` in a fresh temporary directory (the devices file goes beside it) and the scenario's own settings (`SENTRY_WEBHOOK_SECRET`, `FAKE_AGENT_STEP_MS`, the watch and agent limits) in its environment, so every adapter is fake. Before the state file was its own, the server shared the developer's `.data/state.json`: a failed run left its incident open there, and the next run would have restored it beside the new one. `tsx` starts the server as a child process: stopping only the parent leaves port 8796 held, so the rig kills the group.
- The fake metrics adapter delivers the error series while the incident is still diagnosing, so the diagnosing screen already shows `peak 42/min ▲`.

## P11 findings (voice, 2026-11-25)

From `sim:screens` section 11, `sim:e2e` and a throwaway recording probe on simulator 0.9.5.

- `audioControl(true, AudioInputSource.Glasses)` after the startup page exists delivers `audioEvent.audioPcm` as 3200 bytes (100 ms) per event; the bridge log shows it arriving as a JSON number array, which the SDK turns into a `Uint8Array`.
- The first chunk arrives about 200 ms after `audioControl(true)`: a 1.50 s hold produced 1.30 s of PCM on every run. Hardware latency is unknown ☆.
- The simulator records from `--aid <device>` or the system default (`--list-audio-input-devices`). A Bluetooth headset as the default delivered room noise (about -64 dBFS) on one run and all-zero PCM on the next, then disappeared from the list. The MacBook's built-in microphone delivered all-zero PCM throughout, which is what macOS gives with the lid closed. The rig passes `--aid coreaudio:BuiltInMicrophoneDevice` when it is listed, `SIM_AUDIO_DEVICE` overrides that, and `sim:screens` warns on silent audio instead of failing, since the recording path is what it checks.
- No microphone permission dialog appeared on this machine.
- The level meter maps -70 dBFS to empty and 0 dBFS to full, so a quiet room shows one or two cells and speech fills more than half.

## P13 findings (resilience and packaging, 2026-11-26)

From `sim:restore`, `sim:build` and throwaway probes on simulator 0.9.5.

### Storage across a relaunch

- `bridge.setLocalStorage` answers `true`, and `getLocalStorage` reads the value back while the same simulator process runs. After the simulator process is killed and launched again on the same URL, `getLocalStorage` returns `""` for every key. Bridge storage lives only as long as the simulator process ☆.
- The WebView's own `window.localStorage` and cookies for the page origin (`http://127.0.0.1:5183`) survive the relaunch, and they also survive from one scenario run to the next.
- The plugin therefore writes each snapshot to both stores under `oncall-hud.snapshot` and restores the copy with the later `savedAt`. `sim:restore` prints which store it restored from; on this simulator it is always the WebView. On hardware, check whether bridge storage survives a WebView restart ☆.
- The plugin's device token is stored the same way, under `oncall-hud.device`, with the server's origin. A `localStorage` value set less than about a second before the simulator is killed can be missing after the relaunch: with the relaunch right after pairing, the plugin came back without its token in 3 of 12 scenario runs (2026-11-27), and with a 2 s wait it kept it every time. The rig waits 2 s. Whether a phone loses a value the same way is not known ☆.
- Because WebView storage outlives a run, every scenario now starts from the snapshot the previous run left behind, marked `Saved HH:MM` until the hub's first snapshot replaces it a few hundred milliseconds later. The scenarios wait for the hub's snapshot, so this does not change their results.

### What a restored snapshot may do

- A restored snapshot is shown at once, before the socket connects, with the hint `Saved HH:MM · waiting for the server`. The connection mark shows `WS …` or `WS ×`.
- Until a snapshot arrives from the server over an open socket, no command except `SYNC` is sent: `ACCEPT`, `REJECT`, `UNDO_ACCEPT`, `RUNBOOK_STEP_CHECK` and a voice recording are refused with `× Not live · nothing sent`, and the accept hold never starts. Navigation between screens still works. The same rule holds whenever the socket is not open, and a hold in progress when the socket drops is cancelled.
- A restored undo window shows `Accepted PR #N · outcome not known yet` with an empty bar and no countdown, because the server decided the outcome long ago.

### Lifecycle and reconnect

- Both `FOREGROUND_ENTER` and `FOREGROUND_EXIT` hydrate with `GET /api/incidents/active` (see "Other surprises" for why the names cannot be trusted), and neither closes the socket. Only `SYSTEM_EXIT` and `ABNORMAL_EXIT` close it.
- When the socket opens and no snapshot follows within 1 s, the plugin hydrates over HTTP once.

### Production build and packing

- `vite build` bundles only `index.html`; the probe page is not in `dist`. The `[page]`, `[effect]`, `[restore]` info and `[voice]` info lines are behind `import.meta.env.DEV`, so a production build writes none of them; `sim:build` therefore checks the build through the hub and screenshots. Warnings (`[glass]`, `[socket]`, `[hydrate]`, `[persist]`, `[restore]`, `[voice]`) stay in the build.
- `pnpm pack` is pnpm's own tarball command and wins over a script of the same name, also with `--filter`. Run the plugin's script as `pnpm --filter @oncall-hud/plugin run pack`.
- `evenhub pack` (CLI 0.2.0) needs no login. It asks the npm registry for the SDK's `minAppVersion`; with the registry unreachable it warns and uses its bundled map (SDK 0.0.16 → `min_app_version` 2.2.10), so packing works offline. The whitelist entries are plain strings to the CLI; whether the host also needs a `wss://` entry for the socket is not known ☆.
- The `.ehpk` starts with the bytes `EHPK` and is not a zip; the CLI has no command to unpack it, so `sim:build` checks the build that was packed, served by `vite preview`, not the package itself.
