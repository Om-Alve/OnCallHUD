// Screenshots a page with headless Chromium, for looking at your own work.
//   node scripts/shot.mjs <url> <out.png> [--width 1440] [--height 900] [--full] [--scale 2]
//                         [--selector "css"] [--wait 800] [--reduced-motion] [--scroll <px>]
import { chromium } from "playwright";

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node scripts/shot.mjs <url> <out.png> [options]");
  process.exit(1);
}
const flag = (name) => rest.includes(`--${name}`);
const value = (name, fallback) => {
  const i = rest.indexOf(`--${name}`);
  return i === -1 ? fallback : rest[i + 1];
};

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: Number(value("width", 1440)), height: Number(value("height", 900)) },
  deviceScaleFactor: Number(value("scale", 1)),
  reducedMotion: flag("reduced-motion") ? "reduce" : "no-preference",
  colorScheme: "dark",
});
const page = await context.newPage();
page.on("console", (m) => {
  if (m.type() === "error") console.error(`[console.error] ${m.text()}`);
});
page.on("pageerror", (e) => console.error(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: "networkidle" });
const scroll = value("scroll", null);
if (scroll !== null) await page.evaluate((y) => window.scrollTo(0, y), Number(scroll));
await page.waitForTimeout(Number(value("wait", 600)));
const selector = value("selector", null);
if (selector !== null) await page.locator(selector).first().screenshot({ path: out });
else await page.screenshot({ path: out, fullPage: flag("full") });
await browser.close();
console.log(out);
