// Measures LensView against the simulator's own screenshots: each sample drawn with no glow on a
// 576 x 288 canvas, compared pixel by pixel with the reference PNG on black. Per text line it
// prints the box of lit pixels in both; "overlap" is lit pixels in both over lit in either, "same
// level" the share of those within one brightness step. It fails when a reference made from the
// sample's own data differs (✗); lines of references with other data are marked · when they do.
//   node scripts/lens-check.mjs [url] [--only cockpit,diagnosing] [--diff <dir>]
// Needs the dev server (default http://127.0.0.1:5312/sandbox/lens.html).
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? null : args[i + 1];
};
const url = args.find((a) => a.startsWith("http")) ?? "http://127.0.0.1:5312/sandbox/lens.html";
const only = option("only")?.split(",") ?? null;
const diffDir = option("diff");

const W = 576;
const H = 288;
const LIT = 40;
// Pixels whose intensity differs by no more than this count as the same level.
const SAME = 10;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on("pageerror", (e) => console.error(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: "networkidle" });

/** Intensity 0-255 of each pixel, composited on black: green times alpha. */
const intensity = (rgba) => {
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.round((rgba[i * 4 + 1] * rgba[i * 4 + 3]) / 255);
  return out;
};

async function referencePixels(src) {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  }, src);
}

function bounds(img, box) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = Math.max(0, box.y); y < Math.min(H, box.y + box.h); y++) {
    for (let x = Math.max(0, box.x); x < Math.min(W, box.x + box.w); x++) {
      if (img[y * W + x] > LIT) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

async function saveDiff(name, mine, ref) {
  mkdirSync(diffDir, { recursive: true });
  const rgba = new Array(W * H * 4).fill(0);
  for (let i = 0; i < W * H; i++) {
    // Red: only in LensView. Blue: only in the reference. White: both.
    const a = mine[i] > LIT;
    const b = ref[i] > LIT;
    rgba[i * 4] = a ? 255 : 0;
    rgba[i * 4 + 1] = a && b ? 255 : 0;
    rgba[i * 4 + 2] = b ? 255 : 0;
    rgba[i * 4 + 3] = 255;
  }
  const png = await page.evaluate(
    ({ rgba, W, H }) => {
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    },
    { rgba, W, H },
  );
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${diffDir}/lens-diff-${name}.png`, Buffer.from(png, "base64"));
}

const names = (await page.evaluate(() => window.lensCheck.names)).filter(
  (n) => only === null || only.includes(n),
);
let failed = false;
for (const name of names) {
  const src = await page.evaluate((n) => window.lensCheck.reference(n), name);
  if (src === undefined) {
    console.log(`${name}: no reference`);
    continue;
  }
  const exact = await page.evaluate((n) => window.lensCheck.exact(n), name);
  const mine = intensity(await page.evaluate((n) => window.lensCheck.render(n), name));
  const ref = intensity(await referencePixels(src));
  let both = 0;
  let either = 0;
  let same = 0;
  let litMine = 0;
  let litRef = 0;
  for (let i = 0; i < W * H; i++) {
    const a = mine[i] > LIT;
    const b = ref[i] > LIT;
    if (a) litMine++;
    if (b) litRef++;
    if (a || b) {
      either++;
      if (a && b) both++;
      if (Math.abs(mine[i] - ref[i]) <= SAME) same++;
    }
  }
  const overlap = either === 0 ? 1 : both / either;
  const levels = either === 0 ? 1 : same / either;
  console.log(
    `\n${name} vs ${src.split("/").at(-1)}${exact ? "" : " (other data)"}: lit ${litMine} / ${litRef} px, overlap ${(overlap * 100).toFixed(1)}%, same level ${(levels * 100).toFixed(1)}%`,
  );
  const lines = await page.evaluate((n) => window.lensCheck.lines(n), name);
  for (const line of lines) {
    const a = bounds(mine, line);
    const b = bounds(ref, line);
    if (a === null && b === null) continue;
    if (a === null || b === null) {
      if (exact) failed = true;
      console.log(
        `  ${exact ? "✗" : "·"} ${line.label.slice(0, 60)}: ink only in ${a === null ? "reference" : "LensView"}`,
      );
      continue;
    }
    const d = Math.max(
      Math.abs(a.x0 - b.x0),
      Math.abs(a.y0 - b.y0),
      Math.abs(a.x1 - b.x1),
      Math.abs(a.y1 - b.y1),
    );
    const mark = d <= 2 ? "✓" : exact ? "✗" : "·";
    if (d > 2 && exact) failed = true;
    console.log(
      `  ${mark} ${line.label.slice(0, 60).padEnd(60)} x ${a.x0}-${a.x1} y ${a.y0}-${a.y1}` +
        (d === 0 ? "  same" : `  ref x ${b.x0}-${b.x1} y ${b.y0}-${b.y1}  (${d} px)`),
    );
  }
  if (exact && (overlap < 0.99 || levels < 0.99)) failed = true;
  if (diffDir !== null) await saveDiff(name, mine, ref);
}
await browser.close();
console.log(
  failed ? "\nFAIL: a same-data reference differs" : "\nOK: every same-data reference matches",
);
process.exitCode = failed ? 1 : 0;
