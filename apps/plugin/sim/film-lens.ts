// The lens captures for the film "Belay On" (video/film/SHOTS.md, "Lens captures").
//
// Drives the real plugin in the simulator through one incident, INC-212, with a scripted hub, and
// saves the glasses screenshots to video/film/assets/lens: each PNG as the simulator returned it,
// a 2x nearest-neighbour copy in 2x/, a contact sheet on black and captures.json with the text and
// the capture time of every file. Nothing is written unless every expectation holds.
//
// The incident runs in real time, so the clock on the lens and "opened HH:MM" agree
// with each other. The alert goes out at second :40 of a minute, which puts the minute change in
// the pause while the agent drafts the fix and not in the middle of a sequence.
//
// Usage: pnpm --filter @oncall-hud/plugin run sim:film-lens   (two to three minutes)
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { GLASS_HEIGHT, GLASS_WIDTH } from "@oncall-hud/protocol";
import {
  HOLD_TO_ACCEPT_MS,
  type Incident,
  type Proposal,
  parseServerMessage,
  type Stage,
  UNDO_WINDOW_MS,
} from "@oncall-hud/protocol/v2";
import { BODY_TOP, CONNECTION_MARK, FULL_WIDTH, LEFT, linesHeight } from "../src/screens/chrome";
import { SPARK } from "../src/screens/cockpit";
import { fixtures } from "../src/test-fixtures";
import { PR_DETAIL } from "./fixtures";
import { type Snapshot, voiceMs } from "./hub";
import { decodePng, litPixels, type Rgba } from "./png";
import { ARTIFACTS_DIR, AUTOMATION_PORT, type Rig, runScenario } from "./rig";

const OUT_DIR = resolve(import.meta.dirname, "../../../video/film/assets/lens");

const INCIDENT_ID = "INC-212";
const SERVICE = "checkout-api";
const PR_NUMBER = 42;
const CAUSE = "Empty cart read in checkout.ts:70";
const FIX = "No promotion when cart has no items";
const FIX_TWEAKED = "Warn + no promotion on empty cart";
const INSTRUCTION = "Also log a warning before returning 400.";
// One value per minute, ending at the alert: a quiet quarter of an hour, then the crash.
const SERIES = [...new Array<number>(14).fill(0), 12];

/** When each beat happens, in ms after the alert. */
const AT = {
  secondStep: 1_500,
  thirdStep: 3_000,
  fixReady: 24_000,
  speak: 27_000,
  fixRevised: 44_000,
  openConfirm: 47_000,
  hold: 49_000,
  resolved: 62_000,
};
const ALERT_SECOND = 40;

// The plugin redraws a moving bar every 100 ms, a few ms late each time (50 ms late after 2 s).
// 88 ms after each 100 ms mark is clear of the redraw before it and the one after it for longest.
const HOLD_PHASE_MS = 88;
const HOLD_FRAMES = 21;
const HOLD_RELEASE_MS = 2_300;
// While recording, the lens also redraws whenever the sound level changes, at no fixed pace. So
// the recording is shot every 40 ms and the frames the log can vouch for are kept.
const LISTENING_BURST_MS = Array.from({ length: 35 }, (_, i) => 100 + i * 40);
const LISTENING_TARGETS_MS = [250, 525, 800, 1_075, 1_350];
const LISTENING_RELEASE_MS = 1_500;
const UNDO_BURST_MS = [300, 340, 380, 420, 460];
const BURST_TOLERANCE_MS = 120;
// Measured on simulator 0.9.5 with a screenshot every 7 ms through a hold: a redraw reached the
// screenshot between 2 ms before and 21 ms after its "[page]" line.
const RENDER_LAG_MS = 30;
const LOG_LAG_MS = 5;
// The accept confirm's bar and the voice screen's level meter (src/screens/ready.ts, voice.ts).
const BAR_CELLS = 20;
const HOLD_BAR = { x: LEFT, y: 152, width: FULL_WIDTH, height: linesHeight(1) };
const VOICE_METER = {
  x: LEFT + 26,
  y: BODY_TOP + 48,
  width: FULL_WIDTH - 26,
  height: linesHeight(1),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const pad2 = (n: number) => String(n).padStart(2, "0");

function fail(message: string): never {
  throw new Error(message);
}

function must(condition: boolean, message: string): asserts condition {
  if (!condition) fail(message);
}

// ---------------------------------------------------------------------------------------------
// The incident
// ---------------------------------------------------------------------------------------------

function proposal(tests: number, summary: string, headSha: string): Proposal {
  return {
    summary,
    pullRequest: {
      number: PR_NUMBER,
      url: `https://github.com/acme/checkout-api/pull/${PR_NUMBER}`,
      branch: "oncall/fix-7212-a41c",
      status: "DRAFT",
      headSha,
      detail: PR_DETAIL,
    },
    tests: { kind: "counted", command: "npm test", passed: tests, total: tests },
    testedOn: "1111111111111111111111111111111111111111",
  };
}

const RUNBOOK: NonNullable<Incident["runbook"]> = {
  title: "Null Cart Guard",
  notionPageId: "runbook-4",
  steps: [
    "Confirm errors started with the last deploy",
    "Guard the empty cart before the promotion",
    "Add a test that prices an empty cart",
    "Watch the error rate return to baseline",
  ],
  checkedSteps: [],
};

const FIRST_FIX = proposal(17, FIX, "9c1e4b7a2d5f8036b1c4e7a0d3f6295b8c1e4a70");
const REVISED_FIX = proposal(18, FIX_TWEAKED, "3b7f0a2c5e8d1b4f7a0c3e6d9b2f5a8c1e4d7b03");

type ProgressStep = Extract<Stage, { phase: "diagnosing" }>["steps"][number];

// The labels apps/server's fixer reports, in the order it reports them.
const STEPS: ProgressStep[][] = [
  [{ id: "trace", label: "Pulling stack trace", status: "running" }],
  [
    { id: "trace", label: "Pulled stack trace (checkout.ts:70)", status: "done" },
    { id: "runbook", label: "Searching runbooks", status: "running" },
  ],
  [
    { id: "trace", label: "Pulled stack trace (checkout.ts:70)", status: "done" },
    { id: "runbook", label: "Matched runbook (Null Cart Guard)", status: "done" },
    { id: "fix", label: "Claude drafting fix & running tests...", status: "running" },
  ],
];

function story(openedAt: number) {
  const f = fixtures(openedAt);
  const board = (incidents: Incident[], recent: Snapshot["recent"] = []): Snapshot => ({
    ...f.board(incidents, { serverTime: Date.now(), recent }),
    services: [SERVICE, "auth-api", "worker"],
  });
  const at = (stage: Stage): Incident =>
    f.incident(stage, {
      incidentId: INCIDENT_ID,
      service: SERVICE,
      errorRateSeries: SERIES,
      runbook: RUNBOOK,
    });
  const ready = (fix: Proposal) =>
    ({ phase: "ready", rootCause: CAUSE, fix: { status: "tested", proposal: fix } }) as const;
  const revised = (appliedAt: number): Proposal => ({
    ...REVISED_FIX,
    appliedTweaks: [{ instruction: INSTRUCTION, via: "voice", appliedAt }],
  });
  const merged = (appliedAt: number, mergedAt: number) => ({
    kind: "fix" as const,
    proposal: {
      ...revised(appliedAt),
      pullRequest: { ...REVISED_FIX.pullRequest, status: "MERGED" as const },
    },
    mergeSha: "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
    mergedAt,
  });
  return {
    standby: () => board([]),
    diagnosing: (steps: ProgressStep[]) =>
      board([at({ phase: "diagnosing", startedAt: openedAt, steps })]),
    ready: () => board([at(ready(FIRST_FIX))]),
    revising: () =>
      board([
        at({
          phase: "ready",
          rootCause: CAUSE,
          fix: { status: "revising", proposal: FIRST_FIX, instruction: INSTRUCTION, via: "voice" },
        }),
      ]),
    revised: (appliedAt: number) => board([at(ready(revised(appliedAt)))]),
    undoWindow: (appliedAt: number, undoDeadline: number) =>
      board([
        at({
          phase: "undo_window",
          accepted: { kind: "fix", before: ready(revised(appliedAt)) },
          undoDeadline,
        }),
      ]),
    merging: (appliedAt: number) =>
      board([
        at({ phase: "merging", accepted: { kind: "fix", before: ready(revised(appliedAt)) } }),
      ]),
    watching: (appliedAt: number, mergedAt: number) =>
      board([
        at({
          phase: "watching",
          merged: merged(appliedAt, mergedAt),
          watchUntil: mergedAt + 5 * 60_000,
          eventsSinceMerge: 0,
        }),
      ]),
    resolved: (appliedAt: number, mergedAt: number, resolvedAt: number) =>
      board(
        [],
        [
          {
            incidentId: INCIDENT_ID,
            service: SERVICE,
            stage: { phase: "resolved", merged: merged(appliedAt, mergedAt), resolvedAt },
          },
        ],
      ),
  };
}

const STANDBY: Snapshot = story(Date.now()).standby();

// ---------------------------------------------------------------------------------------------
// Capturing
// ---------------------------------------------------------------------------------------------

interface Frame {
  bytes: Uint8Array;
  requestedAt: number;
  receivedAt: number;
  /** When the long press of this frame's sequence was posted; null outside a sequence. */
  pressedAt: number | null;
}

interface Shot extends Frame {
  name: string;
  state: string;
}

async function grab(pressedAt: number | null = null): Promise<Frame> {
  const requestedAt = Date.now();
  const response = await fetch(`http://127.0.0.1:${AUTOMATION_PORT}/api/screenshot/glasses`);
  if (!response.ok) fail(`the glasses screenshot answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, requestedAt, receivedAt: Date.now(), pressedAt };
}

const shots: Shot[] = [];

/** A still: the page has been on the lens for a quarter of a second before the screenshot. */
async function still(name: string, state: string) {
  await sleep(250);
  shots.push({ ...(await grab()), name, state });
}

/** One frame at each offset after `from`. */
async function burst(from: number, offsetsMs: number[], pressedAt: number | null) {
  const frames: Frame[] = [];
  for (const offset of offsetsMs) {
    await sleep(from + offset - Date.now());
    frames.push(await grab(pressedAt));
  }
  return frames;
}

const has = (texts: string[], fragment: string) => texts.some((t) => t.includes(fragment));

/** Shows the board on the lens and returns when the hub sent it. */
async function push(
  rig: Rig,
  snapshot: Snapshot,
  screen: string,
  fragment?: string,
): Promise<number> {
  // The hub sends whatever it is given; the plugin would drop an invalid board without a word.
  const parsed = parseServerMessage(snapshot);
  if (!parsed.ok) fail(`the ${screen} board is not a valid message: ${parsed.error}`);
  const mark = await rig.mark();
  const shownAt = Date.now();
  rig.hub.show(parsed.message as Snapshot);
  await rig.waitForPage(
    `the ${screen} screen${fragment === undefined ? "" : ` with "${fragment}"`}`,
    mark,
    (p) => p.screen === screen && (fragment === undefined || has(p.texts, fragment)),
  );
  return shownAt;
}

function sent(rig: Rig, type: string) {
  return rig.hub.log.filter((r) => r.message.type === type);
}

// ---------------------------------------------------------------------------------------------
// What each capture shows
// ---------------------------------------------------------------------------------------------

interface AppliedPage {
  at: number;
  screen: string;
  texts: string[];
}

interface Capture extends Shot {
  image: Rgba;
  screen: string;
  /** The text containers the lens drew, top to bottom, without the two that draw no text. */
  texts: string[];
}

async function appliedPages(rig: Rig): Promise<AppliedPage[]> {
  return (await rig.console()).flatMap((entry) => {
    if (!entry.message.startsWith("[page] ")) return [];
    const page = JSON.parse(entry.message.slice("[page] ".length)) as {
      screen: string;
      texts: string[];
    };
    return [{ at: entry.ts, screen: page.screen, texts: page.texts }];
  });
}

/**
 * The pages a frame may show. A page reaches the screenshot up to about 20 ms after its "[page]"
 * line and sometimes a few ms before it, so a page logged that close to the request may or may not
 * be in the picture. One candidate means the log says exactly what the frame shows.
 */
function candidates(frame: Frame, pages: AppliedPage[]): AppliedPage[] {
  const settled = pages.filter((p) => p.at <= frame.requestedAt - RENDER_LAG_MS).at(-1);
  const racing = pages.filter(
    (p) => p.at > frame.requestedAt - RENDER_LAG_MS && p.at <= frame.receivedAt + LOG_LAG_MS,
  );
  const distinct: AppliedPage[] = [];
  for (const page of [...(settled === undefined ? [] : [settled]), ...racing]) {
    if (!distinct.some((p) => p.texts.join("\n") === page.texts.join("\n"))) distinct.push(page);
  }
  return distinct;
}

const cellsIn = (page: AppliedPage) => (page.texts.join("\n").match(/█/g) ?? []).length;

/** Cells of a 20-cell bar read off the pixels, given the lit pixels of an empty and a full bar. */
function drawnCells(image: Rgba, box: typeof HOLD_BAR, empty: number, full: number): number {
  return ((litPixels(image, box) - empty) / (full - empty)) * BAR_CELLS;
}

function decode(shot: Shot): Rgba {
  const image = decodePng(shot.bytes);
  must(
    image.width === GLASS_WIDTH && image.height === GLASS_HEIGHT,
    `${shot.name} is ${image.width}x${image.height}`,
  );
  let ink = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] === 0) continue;
    ink++;
    const pure = image.data[i] === 0 && image.data[i + 1] === 255 && image.data[i + 2] === 0;
    if (!pure) fail(`${shot.name} has ink that is not the simulator's green`);
  }
  must(ink > 0, `${shot.name} is empty`);
  must(image.data[3] === 0, `${shot.name} has no transparent background`);
  return image;
}

function withPage(shot: Shot, page: AppliedPage): Capture {
  // Containers 2 and 3 are the input catcher (one space) and the rule (a border, no text).
  const texts = page.texts.filter((_, index) => index !== 1 && index !== 2);
  return { ...shot, image: decode(shot), screen: page.screen, texts };
}

function resolveStill(shot: Shot, pages: AppliedPage[]): Capture {
  const [page, ...others] = candidates(shot, pages);
  if (page === undefined) fail(`no page was on the lens before ${shot.name}`);
  if (others.length > 0) {
    fail(`${shot.name}: the lens changed while the screenshot was taken; run again`);
  }
  return withPage(shot, page);
}

/** The frames of a burst that show `screen` and that the log can vouch for, nearest to each
 * target offset after `from`. */
function pickFromBurst(
  frames: Frame[],
  pages: AppliedPage[],
  screen: string,
  from: number,
  targetsMs: number[],
  name: (index: number) => string,
  state: string,
): Capture[] {
  const certain = frames.filter((frame) => {
    const [page, ...others] = candidates(frame, pages);
    return others.length === 0 && page?.screen === screen;
  });
  const offset = (frame: Frame) => frame.requestedAt - from;
  const picked: Frame[] = [];
  for (const target of targetsMs) {
    const free = certain.filter((frame) => !picked.includes(frame));
    const nearest = free.sort(
      (a, b) => Math.abs(offset(a) - target) - Math.abs(offset(b) - target),
    )[0];
    if (nearest === undefined || Math.abs(offset(nearest) - target) > BURST_TOLERANCE_MS) {
      fail(`${name(picked.length)}: no settled frame near ${target} ms; run again`);
    }
    picked.push(nearest);
  }
  return picked
    .sort((a, b) => a.requestedAt - b.requestedAt)
    .map((frame, index) => resolveStill({ ...frame, name: name(index), state }, pages));
}

/**
 * The hold frames come at a fixed pace, so some land on a redraw. The bar's pixels then say which
 * of the two pages the frame shows.
 */
function resolveHold(shot: Shot, pages: AppliedPage[], empty: number, full: number): Capture {
  const drawn = drawnCells(decode(shot), HOLD_BAR, empty, full);
  const matching = candidates(shot, pages).filter((p) => Math.abs(cellsIn(p) - drawn) < 0.3);
  const [page, ...others] = matching;
  if (page === undefined) {
    const seen = candidates(shot, pages)
      .map((p) => `${cellsIn(p)} cells logged ${shot.requestedAt - p.at} ms before the request`)
      .join(", ");
    writeFileSync(join(ARTIFACTS_DIR, `film-lens-failed-${shot.name}.png`), shot.bytes);
    fail(`${shot.name} draws ${drawn.toFixed(2)} cells; the log has ${seen}`);
  }
  if (others.length > 0) fail(`${shot.name}: two pages fit the picture; run again`);
  return withPage(shot, page);
}

const flat = (shot: Capture) => shot.texts.join("\n").replace(/\s+/g, " ");
const cells = (shot: Capture) => (shot.texts.join("\n").match(/█/g) ?? []).length;

function verify(all: Capture[], rig: Rig, holdPressedAt: number, bar: [number, number]) {
  const shot = (name: string) =>
    all.find((s) => s.name === name) ?? fail(`${name} was not captured`);
  const shows = (name: string, screen: string, ...fragments: string[]) => {
    const s = shot(name);
    must(s.screen === screen, `${name} shows the ${s.screen} screen, expected ${screen}`);
    for (const fragment of fragments) {
      must(flat(s).includes(fragment), `${name} does not show "${fragment}": ${flat(s)}`);
    }
    must(flat(s).endsWith(CONNECTION_MARK.online), `${name} is not marked online`);
  };
  const cursorOnAccept = (name: string) =>
    shot(name).texts.some((t) => t.startsWith("▶ ACCEPT") && t.endsWith("RUNBOOK"));

  shows("lens-standby", "standby", "● ALL SYSTEMS NOMINAL", `Services: ${SERVICE}`);
  for (const [index, steps] of STEPS.entries()) {
    const name = `lens-alert-${index + 1}`;
    shows(name, "diagnosing", `[P1] SENTRY ALERT · ${SERVICE}`, INCIDENT_ID, "peak 12/min ▲");
    const marks = shot(name).texts[1]?.split("\n") ?? [];
    must(marks.length === steps.length, `${name} shows ${marks.length} steps`);
  }
  for (const [name, tests, fix] of [
    ["lens-card-17", 17, FIX],
    ["lens-card-18", 18, FIX_TWEAKED],
  ] as const) {
    shows(name, "cockpit", `[P1] ${SERVICE} · ${INCIDENT_ID}`, CAUSE, fix);
    shows(name, "cockpit", `PR #${PR_NUMBER} · Tests ${tests}/${tests} √`, "peak 12/min ▲");
    must(cursorOnAccept(name), `${name}: the cursor is not on ACCEPT`);
    const lit = litPixels(shot(name).image, SPARK);
    must(lit > 300, `${name}: the sparkline is missing (${lit} lit pixels in its box)`);
  }

  const listening = LISTENING_TARGETS_MS.map((_, index) => shot(`lens-listening-${index + 1}`));
  const elapsed = listening.map((frame) => {
    shows(frame.name, "voice", `VOICE TWEAK · PR #${PR_NUMBER}`, "● Listening…");
    // The level meter is the same 20-cell bar as the hold's, so its pixels can be counted too.
    const drawn = drawnCells(frame.image, VOICE_METER, ...bar);
    must(
      Math.abs(drawn - cells(frame)) < 0.3,
      `${frame.name} draws ${drawn.toFixed(2)} level cells and its page says ${cells(frame)}`,
    );
    return Number(/Listening… (\d+\.\d) s/.exec(flat(frame))?.[1]);
  });
  must(
    elapsed.every((v, i) => i === 0 || v > (elapsed[i - 1] as number)),
    `the listening frames do not count up: ${elapsed.join(", ")}`,
  );
  const voices = sent(rig, "VOICE_TWEAK");
  must(voices.length === 1, `the hub got ${voices.length} VOICE_TWEAK messages, expected 1`);
  shows("extra-voice-sending", "voice", "▶ Sending", "Transcribing…");
  shows("lens-revising", "cockpit", `PR #${PR_NUMBER} · revising…`, `"${INSTRUCTION.slice(0, 20)}`);

  shows("lens-confirm", "accept_confirm", `CONFIRM MERGE · PR #${PR_NUMBER}`, "Tests 18/18 √");
  must(cells(shot("lens-confirm")) === 0, "lens-confirm: the bar is not empty");
  const hold = Array.from({ length: HOLD_FRAMES }, (_, k) => shot(`lens-hold-${pad2(k)}`));
  for (const [k, frame] of hold.entries()) {
    const last = k === HOLD_FRAMES - 1;
    const caption = last ? "Accepted · waiting for the server…" : "Holding… ";
    shows(frame.name, "accept_confirm", `CONFIRM MERGE · PR #${PR_NUMBER}`, caption);
    // The plugin's redraws run late by up to half a step near the end, and a redraw 50 ms late
    // rounds up to the next cell, so a frame may be one cell ahead. It is never behind.
    const shown = cells(frame);
    must(
      shown === k || (shown === k + 1 && !last),
      `${frame.name} shows ${shown} cells, expected ${k} or ${k + 1}`,
    );
  }
  const accepts = sent(rig, "ACCEPT");
  must(accepts.length === 1, `the hub got ${accepts.length} ACCEPT messages, expected 1`);
  const accept = accepts[0]?.message;
  must(
    accept?.type === "ACCEPT" &&
      accept.incidentId === INCIDENT_ID &&
      accept.proposal === "fix" &&
      accept.headSha === REVISED_FIX.pullRequest.headSha,
    `the hub got ${JSON.stringify(accept)}`,
  );
  const acceptAfter = (accepts[0]?.at ?? 0) - holdPressedAt;
  must(
    acceptAfter >= HOLD_TO_ACCEPT_MS && acceptAfter < HOLD_TO_ACCEPT_MS + 100,
    `ACCEPT arrived ${acceptAfter} ms after the press`,
  );

  shows("extra-undo", "undo", `ACCEPTED · PR #${PR_NUMBER}`, `Merging PR #${PR_NUMBER} in 3…`);
  shows("extra-merging", "merging", `▶ Merging PR #${PR_NUMBER}…`);
  shows("extra-watching", "watching", `WATCHING · ${INCIDENT_ID}`, `Merged fix PR #${PR_NUMBER}`);
  shows("lens-merged", "resolved", `RESOLVED · ${INCIDENT_ID}`, `√ Fix PR #${PR_NUMBER} merged`);
  must(rig.hub.rejected.length === 0, `the hub rejected ${rig.hub.rejected.length} frames`);
  return {
    acceptAfter,
    voiceAudioMs: voiceMs(voices[0]?.message ?? { type: "SYNC" }),
    holdCells: hold.map(cells),
    listening: elapsed,
  };
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, body: Uint8Array): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const out = Buffer.alloc(typed.length + 8);
  out.writeUInt32BE(body.length, 0);
  typed.copy(out, 4);
  out.writeUInt32BE(crc32(typed), typed.length + 4);
  return out;
}

function encodePng(image: Rgba): Buffer {
  const stride = image.width * 4;
  const raw = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y++) {
    raw.set(image.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/** Every pixel becomes a 2x2 block of the same RGBA value. */
function twice(image: Rgba): Rgba {
  const width = image.width * 2;
  const out = new Uint8Array(width * image.height * 2 * 4);
  for (let y = 0; y < image.height * 2; y++) {
    for (let x = 0; x < width; x++) {
      const from = ((y >> 1) * image.width + (x >> 1)) * 4;
      out.set(image.data.subarray(from, from + 4), (y * width + x) * 4);
    }
  }
  return { width, height: image.height * 2, data: out };
}

// A 3x5 face for the contact sheet's labels, five rows of three bits per glyph.
const GLYPHS: Record<string, string> = {
  a: "010101111101101",
  b: "110101110101110",
  c: "011100100100011",
  d: "110101101101110",
  e: "111100110100111",
  f: "111100110100100",
  g: "011100101101011",
  h: "101101111101101",
  i: "111010010010111",
  j: "001001001101010",
  k: "101101110101101",
  l: "100100100100111",
  m: "101111111101101",
  n: "111101101101101",
  o: "010101101101010",
  p: "110101110100100",
  q: "010101101111011",
  r: "110101110101101",
  s: "011100010001110",
  t: "111010010010010",
  u: "101101101101111",
  v: "101101101101010",
  w: "101101111111101",
  x: "101101010101101",
  y: "101101010010010",
  z: "111001010100111",
  "0": "111101101101111",
  "1": "010110010010111",
  "2": "111001111100111",
  "3": "111001111001111",
  "4": "101101111001001",
  "5": "111100111001111",
  "6": "111100111101111",
  "7": "111001001001001",
  "8": "111101111101111",
  "9": "111101111001111",
  "-": "000000111000000",
};

const SHEET = { columns: 5, margin: 16, gap: 16, label: 24, glyph: 3 };

function contactSheet(captures: Capture[]): Rgba {
  const rows = Math.ceil(captures.length / SHEET.columns);
  const cellHeight = SHEET.label + GLASS_HEIGHT;
  const width = SHEET.margin * 2 + SHEET.columns * GLASS_WIDTH + (SHEET.columns - 1) * SHEET.gap;
  const height = SHEET.margin * 2 + rows * cellHeight + (rows - 1) * SHEET.gap;
  const data = new Uint8Array(width * height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const set = (x: number, y: number, r: number, g: number, b: number) =>
    data.set([r, g, b], (y * width + x) * 4);

  for (const [index, shot] of captures.entries()) {
    const left = SHEET.margin + (index % SHEET.columns) * (GLASS_WIDTH + SHEET.gap);
    const top = SHEET.margin + Math.floor(index / SHEET.columns) * (cellHeight + SHEET.gap);
    let pen = left;
    for (const ch of shot.name) {
      const glyph = GLYPHS[ch] ?? "";
      for (const [bit, on] of [...glyph].entries()) {
        if (on !== "1") continue;
        for (let dy = 0; dy < SHEET.glyph; dy++) {
          for (let dx = 0; dx < SHEET.glyph; dx++) {
            const x = pen + (bit % 3) * SHEET.glyph + dx;
            const y = top + Math.floor(bit / 3) * SHEET.glyph + dy;
            set(x, y, 150, 150, 150);
          }
        }
      }
      pen += 4 * SHEET.glyph;
    }
    // A dim outline one pixel outside the capture marks the edge of the lens.
    const imageTop = top + SHEET.label;
    for (let x = -1; x <= GLASS_WIDTH; x++) {
      set(left + x, imageTop - 1, 45, 45, 45);
      set(left + x, imageTop + GLASS_HEIGHT, 45, 45, 45);
    }
    for (let y = -1; y <= GLASS_HEIGHT; y++) {
      set(left - 1, imageTop + y, 45, 45, 45);
      set(left + GLASS_WIDTH, imageTop + y, 45, 45, 45);
    }
    for (let y = 0; y < GLASS_HEIGHT; y++) {
      for (let x = 0; x < GLASS_WIDTH; x++) {
        const from = (y * GLASS_WIDTH + x) * 4;
        const alpha = (shot.image.data[from + 3] as number) / 255;
        if (alpha === 0) continue;
        const over = (channel: number) =>
          Math.round((shot.image.data[from + channel] as number) * alpha);
        set(left + x, imageTop + y, over(0), over(1), over(2));
      }
    }
  }
  return { width, height, data };
}

function save(
  captures: Capture[],
  openedAt: number,
  result: { acceptAfter: number; voiceAudioMs: number },
) {
  mkdirSync(join(OUT_DIR, "2x"), { recursive: true });
  for (const shot of captures) {
    writeFileSync(join(OUT_DIR, `${shot.name}.png`), shot.bytes);
    writeFileSync(join(OUT_DIR, "2x", `${shot.name}.png`), encodePng(twice(shot.image)));
  }
  writeFileSync(join(OUT_DIR, "contact.png"), encodePng(contactSheet(captures)));
  const record = {
    incident: INCIDENT_ID,
    alertAt: new Date(openedAt).toISOString(),
    holdToAcceptMs: result.acceptAfter,
    voiceAudioMs: result.voiceAudioMs,
    captures: captures.map((shot) => ({
      file: `${shot.name}.png`,
      state: shot.state,
      screen: shot.screen,
      text: shot.texts.join("\n"),
      capturedAt: new Date(shot.requestedAt).toISOString(),
      afterAlertMs: shot.requestedAt - openedAt,
      afterPressMs: shot.pressedAt === null ? null : shot.requestedAt - shot.pressedAt,
      screenshotTookMs: shot.receivedAt - shot.requestedAt,
    })),
  };
  writeFileSync(join(OUT_DIR, "captures.json"), `${JSON.stringify(record, null, 2)}\n`);
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

await runScenario("sim:film-lens", { snapshot: STANDBY }, async (rig) => {
  await rig.waitForPage(
    "standby online",
    -1,
    (p) =>
      p.screen === "standby" &&
      has(p.texts, "● ALL SYSTEMS NOMINAL") &&
      (p.texts.at(-1) ?? "").endsWith(CONNECTION_MARK.online),
  );

  // Standby three seconds before the alert, so both carry the same minute.
  const untilAlert = (ALERT_SECOND * 1000 - (Date.now() % 60_000) + 60_000) % 60_000;
  const openedAt = Date.now() + (untilAlert < 5_000 ? untilAlert + 60_000 : untilAlert);
  console.log(`  the alert goes out at ${new Date(openedAt).toLocaleTimeString()}`);
  const at = (ms: number) => sleep(openedAt + ms - Date.now());
  const incident = story(openedAt);
  await at(-3_000);
  await still("lens-standby", "Standby");

  await at(0);
  for (const [index, steps] of STEPS.entries()) {
    if (index === 1) await at(AT.secondStep);
    if (index === 2) await at(AT.thirdStep);
    await push(rig, incident.diagnosing(steps), "diagnosing", steps.at(-1)?.label.slice(0, 20));
    const count = ["one agent step", "two agent steps", "three agent steps"][index];
    await still(`lens-alert-${index + 1}`, `Alert with ${count}`);
  }

  await at(AT.fixReady);
  await push(rig, incident.ready(), "cockpit", "Tests 17/17");
  await still("lens-card-17", "Fix card, 17/17, cursor on ACCEPT");

  // A hold on the cockpit records. The release sends the audio; the hub only keeps it.
  await at(AT.speak);
  const voiceMark = await rig.mark();
  const voicePressedAt = Date.now();
  await rig.input("long_press");
  const listeningBurst = await burst(voicePressedAt, LISTENING_BURST_MS, voicePressedAt);
  await sleep(voicePressedAt + LISTENING_RELEASE_MS - Date.now());
  await rig.input("long_press_release");
  await rig.waitForPage(
    "the sending screen",
    voiceMark,
    (p) => p.screen === "voice" && has(p.texts, "Sending"),
  );
  await still("extra-voice-sending", "Voice screen after the release (not in the shot list)");
  await rig.waitFor("VOICE_TWEAK at the hub", () => sent(rig, "VOICE_TWEAK").length > 0, {
    timeoutMs: 5000,
  });
  await push(rig, incident.revising(), "cockpit", "revising…");
  await still("lens-revising", "Revising, with the quoted instruction");

  await at(AT.fixRevised);
  const revisedAt = Date.now();
  await push(rig, incident.revised(revisedAt), "cockpit", "Tests 18/18");
  await still("lens-card-18", "Fix card after the tweak, 18/18");

  await at(AT.openConfirm);
  const confirmMark = await rig.mark();
  await rig.input("click");
  await rig.waitForPage("the accept confirm", confirmMark, (p) => p.screen === "accept_confirm");
  await still("lens-confirm", "Confirm merge, bar empty");

  // The hub answers ACCEPT only after the last frame, so the full bar stays on the lens.
  await at(AT.hold);
  const holdPressedAt = Date.now();
  await rig.input("long_press");
  const holdBurst = await burst(
    holdPressedAt,
    Array.from({ length: HOLD_FRAMES }, (_, k) => HOLD_PHASE_MS + k * 100),
    holdPressedAt,
  );
  await sleep(holdPressedAt + HOLD_RELEASE_MS - Date.now());
  await rig.input("long_press_release");

  // The undo bar also redraws every 100 ms, from the moment the snapshot arrives.
  const undoDeadline = Date.now() + UNDO_WINDOW_MS;
  const undoAt = await push(rig, incident.undoWindow(revisedAt, undoDeadline), "undo", "in 3…");
  const undoBurst = await burst(undoAt, UNDO_BURST_MS, null);
  await sleep(undoDeadline - Date.now());
  await push(rig, incident.merging(revisedAt), "merging");
  await still("extra-merging", "Merging (not in the shot list)");
  const mergedAt = Date.now();
  await push(rig, incident.watching(revisedAt, mergedAt), "watching");
  await still("extra-watching", "Watching after the merge (not in the shot list)");

  // The film's clock: the watch is cut short here, where the server would wait it out.
  await at(AT.resolved);
  await push(
    rig,
    incident.resolved(revisedAt, mergedAt, openedAt + AT.resolved),
    "resolved",
    "merged",
  );
  await still("lens-merged", "Resolved");

  const pages = await appliedPages(rig);
  const stills = shots.map((shot) => resolveStill(shot, pages));
  const confirm = stills.find((s) => s.name === "lens-confirm") ?? fail("no lens-confirm");
  const holdShots = holdBurst.map(
    (frame, k): Shot => ({ ...frame, name: `lens-hold-${pad2(k)}`, state: "Hold bar filling" }),
  );
  // The last hold frame comes 80 ms after the bar filled, so it calibrates a full bar.
  const lastHold = resolveStill(holdShots.at(-1) as Shot, pages);
  must(
    cells(confirm) === 0 && cells(lastHold) === BAR_CELLS,
    `the bar shows ${cells(lastHold)} cells ${HOLD_PHASE_MS + (HOLD_FRAMES - 1) * 100} ms after the press: the hold started late; run again`,
  );
  const bar: [number, number] = [
    litPixels(confirm.image, HOLD_BAR),
    litPixels(lastHold.image, HOLD_BAR),
  ];
  const all = [
    ...stills,
    ...pickFromBurst(
      listeningBurst,
      pages,
      "voice",
      voicePressedAt,
      LISTENING_TARGETS_MS,
      (index) => `lens-listening-${index + 1}`,
      "Voice screen while recording",
    ),
    ...holdShots.map((shot) => resolveHold(shot, pages, ...bar)),
    ...pickFromBurst(
      undoBurst,
      pages,
      "undo",
      undoAt,
      [UNDO_BURST_MS[0] as number],
      () => "extra-undo",
      "Undo window, 3 s to go (not in the shot list)",
    ),
  ].sort((a, b) => a.requestedAt - b.requestedAt);

  const result = verify(all, rig, holdPressedAt, bar);
  rig.pass(`${all.length} captures show what the shot list asks for`);
  rig.pass(`the hold sent one ACCEPT ${result.acceptAfter} ms after the press`);
  rig.pass(`cells in the hold frames: ${result.holdCells.join(" ")}`);
  const skipped = result.holdCells.findIndex((shown, k) => shown !== k);
  if (skipped >= 0) {
    console.log(`  note the plugin's redraws ran late and its bar never showed ${skipped} cells`);
  }
  const holdFrames = all.filter((s) => s.name.startsWith("lens-hold-"));
  const spacing = holdFrames
    .slice(1)
    .map((s, i) => s.requestedAt - (holdFrames[i] as Shot).requestedAt);
  const slowest = Math.max(...holdFrames.map((s) => s.receivedAt - s.requestedAt));
  rig.pass(
    `hold frames ${Math.min(...spacing)}–${Math.max(...spacing)} ms apart, each screenshot ≤ ${slowest} ms`,
  );
  rig.pass(`the voice hold sent one VOICE_TWEAK with ${result.voiceAudioMs} ms of audio`);
  const listenedAt = all
    .filter((s) => s.name.startsWith("lens-listening-"))
    .map((s) => s.requestedAt - voicePressedAt);
  const counted = result.listening.map((v) => v.toFixed(1)).join(", ");
  rig.pass(`listening frames at ${listenedAt.join(", ")} ms show ${counted} s`);
  save(all, openedAt, result);
  rig.pass(`saved ${all.length} captures, their 2x copies, contact.png and captures.json`);
  console.log(`  in  ${OUT_DIR}`);
});
