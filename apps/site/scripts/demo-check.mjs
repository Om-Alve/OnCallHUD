// Plays the live demo console end to end in a real browser, against the real simulation, and fails
// on any console error. Screenshots of the interesting states go to the directory given.
//   node scripts/demo-check.mjs [url] [outDir]
// The url defaults to the console's sandbox on port 5313; the built site works too.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://127.0.0.1:5313/sandbox/demo.html";
const out = process.argv[3] ?? "demo-check";
mkdirSync(out, { recursive: true });

const errors = [];
const log = (...args) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);

const browser = await chromium.launch();
let failed = false;
try {
  await desktop();
  await narrow();
} catch (error) {
  failed = true;
  console.error(`FAIL: ${error instanceof Error ? error.stack : error}`);
} finally {
  await browser.close();
}
if (errors.length > 0) {
  failed = true;
  console.error(`FAIL: ${errors.length} console error(s):\n${errors.join("\n")}`);
}
if (failed) process.exit(1);
log("PASS");

async function open(width, height, options = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "dark",
    deviceScaleFactor: 1,
    ...options,
  });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`[console.error] ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-demo-console][data-connection="online"]', { timeout: 15000 });
  return page;
}

/** Helpers bound to one page. */
function driver(page) {
  const console_ = page.locator("[data-demo-console]");
  const coach = page.locator("[data-guide]");
  const attr = (name) => console_.getAttribute(name);
  const wait = (name, value, timeout) =>
    page.waitForSelector(`[data-demo-console][${name}="${value}"]`, { timeout });
  return {
    console_,
    shot: async (name) => {
      await console_.screenshot({ path: join(out, `${name}.png`) });
      log(`shot ${name}: ${(await coach.textContent()).replace(/\s+/g, " ").trim().slice(0, 150)}`);
    },
    screen: () => attr("data-screen"),
    waitScreen: async (id, timeout = 30000) => {
      await wait("data-screen", id, timeout);
      log(`screen ${id}`);
    },
    /** Waits for one of the coach's states, such as "cockpit" or "voice-review". */
    waitKey: async (key, timeout = 30000) => {
      await wait("data-coach-key", key, timeout);
      log(`state ${key}`);
    },
    ring: (name) => page.locator(`[data-ring="${name}"]`),
    lens: page.locator("[data-lens-focus]"),
    /** A real pointer press in the middle of a target, released after `ms`. */
    press: async (target, ms, during) => {
      const box = await target.boundingBox();
      if (box === null) throw new Error("nothing to press");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      if (during) {
        await page.waitForTimeout(during.at);
        await during.run();
        await page.waitForTimeout(ms - during.at);
      } else await page.waitForTimeout(ms);
      await page.mouse.up();
    },
    crash: (id) => page.locator(`[data-crash="${id}"]`).click(),
    effect: (name) => page.locator(`[data-ring="${name}"]`).getAttribute("aria-description"),
    tone: (name) => page.locator(`[data-ring="${name}"]`).getAttribute("data-tone"),
  };
}

async function desktop() {
  const page = await open(1440, 900);
  const d = driver(page);
  const { shot, waitScreen, waitKey, ring, lens, press } = d;
  const reset = async () => {
    await page.getByRole("button", { name: "Reset" }).click();
    await waitScreen("standby");
    await page.waitForSelector('[data-start="crash"]', { timeout: 5000 });
  };

  await page.locator("#demo").scrollIntoViewIfNeeded();
  await page.waitForSelector('[data-start="crash"]', { timeout: 10000 });
  await page.waitForTimeout(4500);
  await shot("01-start");

  // Keys belong to the page while focus is outside the console.
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null,
  );
  await page.keyboard.press("d");
  await page.waitForTimeout(300);
  if ((await page.locator('[role="log"] [data-events] li').count()) !== 0) {
    throw new Error("a key outside the console reached the ring");
  }
  log("keys outside the console are left alone");

  // The start crashes the first service and leaves once the incident opens.
  await page.locator('[data-start="crash"]').click();
  await waitScreen("diagnosing", 10000);
  await page.waitForSelector('[data-start="crash"]', { state: "detached", timeout: 2000 });
  await page.waitForTimeout(1500);
  await shot("02-diagnosing-waiting");
  await waitKey("cockpit", 60000);
  if ((await d.tone("tap")) !== "next") throw new Error("Tap is not the next move on the cockpit");
  log(`cockpit: Tap "${await d.effect("tap")}", Hold "${await d.effect("hold")}"`);
  await shot("03-cockpit");

  // A refused input: a hold on the lens shorter than the voice minimum, which the lens explains.
  await press(lens, 450);
  await page.waitForSelector("[data-coach] >> text=The lens says", { timeout: 5000 });
  await shot("04-refused-short-hold");
  await waitKey("cockpit", 15000);

  // Voice, held on the wearer's view itself: the text box beside Hold is what it hears.
  await page
    .getByLabel("What the microphone hears")
    .fill("Also log a warning before returning 400");
  await press(lens, 1900, { at: 1100, run: () => shot("05-voice-recording-on-the-lens") });
  await waitKey("voice-review", 15000);
  await shot("06-voice-review");
  // A click on the lens is a tap: it sends the words.
  await lens.click({ position: { x: 80, y: 80 } });
  await waitScreen("cockpit", 15000);
  await waitKey("cockpit", 60000);
  log("the revised fix is ready");

  // Open the fix by tapping the lens, see the diff with D, go back with Enter on the lens.
  await lens.click({ position: { x: 80, y: 80 } });
  await waitScreen("accept_confirm", 5000);
  await lens.focus();
  await page.keyboard.press("d");
  await waitScreen("pr_detail", 5000);
  await page.keyboard.press("ArrowDown");
  await shot("07-pr-detail");
  await page.keyboard.press("Enter");
  await waitScreen("accept_confirm", 5000);

  // Released early on the Hold button, then the real 2.3 s hold on the lens.
  await press(ring("hold"), 700);
  await waitKey("accept-released", 5000);
  await shot("08-released-early");
  await press(lens, 2550, { at: 1400, run: () => shot("09-hold-on-the-lens") });
  await waitScreen("undo", 5000);
  await shot("10-undo");
  await waitScreen("watching", 30000);
  await page.waitForTimeout(1200);
  await shot("11-watching");
  await waitScreen("resolved", 60000);
  await page.waitForSelector('[data-ending="resolved"]', { timeout: 5000 });
  const ending = await page.locator("[data-ending]").textContent();
  if (!/in \d+ s|in \d+ min/.test(ending)) throw new Error(`the ending has no time: ${ending}`);
  await shot("12-ending-resolved");

  // The ending's next crash closes the card and opens the next incident.
  await page.locator("[data-next-crash]").click();
  await waitScreen("diagnosing", 15000);
  await waitKey("cockpit", 60000);
  await ring("tap").click();
  await waitScreen("accept_confirm", 5000);
  await press(ring("hold"), 2300);
  await waitScreen("watching", 30000);
  // The errors come back, from the button by the coach line.
  await page
    .locator("[data-guide]")
    .getByRole("button", { name: "Make the errors come back" })
    .click();
  await waitScreen("regressed", 15000);
  await page.waitForTimeout(400);
  await shot("13-regressed");
  await waitKey("regressed", 30000);
  await ring("tap").click();
  await waitScreen("accept_confirm", 30000);
  // This time from the keyboard: Space held on the focused lens.
  await lens.focus();
  await page.keyboard.down(" ");
  await page.waitForTimeout(2300);
  await page.keyboard.up(" ");
  await waitScreen("rolled_back", 60000);
  await page.waitForSelector('[data-ending="rolled_back"]', { timeout: 5000 });
  await shot("14-ending-rolled-back");

  // Reject.
  await reset();
  await d.crash("inventory");
  await waitKey("cockpit", 60000);
  for (let i = 0; i < 4 && (await d.effect("tap")) !== "open the reject"; i += 1) {
    await ring("scroll_down").click();
  }
  await ring("tap").click();
  await waitScreen("reject_confirm", 5000);
  await shot("15-reject-confirm");
  await ring("tap").click();
  await waitScreen("escalated", 15000);
  await shot("16-ending-escalated");

  // Offline and back, from the strip and from the coach's Reconnect.
  await page.getByRole("button", { name: "Cut the connection" }).click();
  await page.waitForSelector('[data-demo-console][data-connection="offline"]', { timeout: 5000 });
  await page.waitForTimeout(600);
  await shot("17-offline");
  await page.locator("[data-guide]").getByRole("button", { name: "Reconnect" }).click();
  await page.waitForSelector('[data-demo-console][data-connection="online"]', { timeout: 10000 });
  log("reconnected");

  // Many incidents: three crashes and the inbox.
  await reset();
  await d.crash("checkout");
  await d.crash("inventory");
  await d.crash("checkout-preview");
  await page.waitForTimeout(1500);
  await lens.focus();
  if ((await d.screen()) !== "inbox") await page.keyboard.press("d");
  await waitScreen("inbox", 5000);
  await page.keyboard.press("ArrowDown");
  await shot("18-inbox-many");
  await page.waitForTimeout(8000);
  await shot("19-long-activity");

  // Play it for me, from the start on the lens, to the end.
  await reset();
  await page.locator('[data-start="play"]').click();
  await page.waitForTimeout(2500);
  await shot("20-playing");
  await page.waitForSelector('[data-ending="resolved"]', { timeout: 180000 });
  await page.waitForTimeout(600);
  await shot("21-play-ending");

  // Playing stops when the visitor takes over.
  await reset();
  await page.locator('[data-start="play"]').click();
  await page.waitForTimeout(1500);
  await ring("scroll_down").click();
  await page.waitForSelector("[data-guide] >> text=You took over", { timeout: 5000 });
  log("playing stops on a visitor's input");

  await reset();
  const events = await page.locator('[role="log"] [data-events] li').count();
  if (events !== 0) throw new Error(`reset left ${events} activity lines`);
  await page.context().close();
}

async function narrow() {
  const page = await open(390, 844, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const d = driver(page);
  await page.locator("#demo").scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (overflow > 0) throw new Error(`390 px: the page scrolls sideways by ${overflow} px`);
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "[data-demo-console] button, [data-demo-console] input, [data-demo-console] a",
      ),
    ]
      .filter((el) => el.getBoundingClientRect().height > 0)
      .filter((el) => el.getBoundingClientRect().height < 44)
      .map((el) => `${el.tagName} "${el.textContent?.trim() || el.getAttribute("aria-label")}"`),
  );
  if (small.length > 0) throw new Error(`390 px: controls under 44 px: ${small.join(", ")}`);
  await page.screenshot({ path: join(out, "22-narrow-start.png"), fullPage: true });
  await page.locator('[data-start="crash"]').tap();
  await page.waitForSelector('[data-demo-console][data-coach-key="cockpit"]', { timeout: 60000 });
  // A touch on the lens is a tap.
  await d.lens.tap({ position: { x: 40, y: 40 } });
  await page.waitForSelector('[data-demo-console][data-screen="accept_confirm"]', {
    timeout: 5000,
  });
  await page.screenshot({ path: join(out, "23-narrow-accept.png"), fullPage: true });
  // With the wearer's view scrolled away, the lens docks under the nav.
  await d.ring("hold").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 200));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, "24-narrow-docked.png") });
  log("390 px: no overflow, every control at least 44 px, a touch on the lens taps");
  await page.context().close();
}
