// Plays story (a) of the simulation in headless Chromium, twice: on the Vite dev server and on a
// production build of the simulation sandbox, and fails on any console error. It is what proves
// the server's modules and their Node shims (src/sim/shims) work in a browser bundle.
//   node scripts/sim-check.mjs [--defaults]
// --defaults runs the demo's own timings (about 35 s a run) instead of shortened ones.
// The dev server is on 5311 with its own optimizer cache; the build goes to a temporary
// directory and is served by `vite preview` on 5321, so index.html and dist/ are left alone.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build, createServer, preview } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const configFile = join(root, "vite.config.ts");
const query = process.argv.includes("--defaults") ? "" : "?stepMs=500&watchMs=6000&graceMs=1500";

function check(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`  ok  ${message}`);
}

/** Story (a): a crash, a voice tweak, the diff, the 2 s hold, the undo window, the watch, resolved. */
async function storyA(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

  const testId = (id) => page.getByTestId(id);
  const press = (name) => page.getByRole("button", { name, exact: true }).click();
  const waitFor = (id, text, timeout = 30_000) =>
    page.waitForFunction(
      ([id, text]) =>
        document.querySelector(`[data-testid="${id}"]`)?.textContent?.includes(text) ?? false,
      [id, text],
      { timeout },
    );
  const screen = (name, timeout) => waitFor("screen", name, timeout);
  const hold = async (ms) => {
    const box = await page.getByRole("button", { name: "hold", exact: true }).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(ms);
    await page.mouse.up();
  };

  await page.goto(url, { waitUntil: "networkidle" });
  await waitFor("connection", "online");
  check((await testId("screen").textContent()) === "standby", "the lens starts on standby, online");

  await press("crash: Empty cart at checkout");
  await screen("diagnosing", 5_000);
  check(true, "the crash brings up the diagnosing screen");
  await waitFor("lens", "Fix #412 · 18/18");
  check((await testId("screen").textContent()) === "cockpit", "the cockpit shows the fix");
  await waitFor("lens", "REVERT");

  await page.getByLabel("transcript").fill("Also log the cart id before returning 400");
  await press("set transcript");
  await hold(1500);
  await waitFor("lens", '"Also log the cart id before returning 400"');
  check((await testId("lens").textContent()).includes("TAP send"), "the lens reads back the words");
  await press("tap");
  await waitFor("lens", "19/19 √");
  check((await testId("lens").textContent()).includes("Log the cart id"), "the fix is revised");

  await press("tap");
  await screen("accept_confirm");
  await press("double tap");
  await screen("pr_detail");
  check((await testId("lens").textContent()).includes("console.warn"), "the diff has the tweak");
  await press("tap");
  await screen("accept_confirm");
  await hold(2300);
  await screen("undo", 5_000);
  check(true, "the 2 s hold opens the undo window");
  await screen("watching");
  check(true, "the fix is merged and watched");
  await screen("resolved", 60_000);
  check(true, "the incident resolves");
  await press("tap");
  await screen("standby");

  const activity = await testId("activity").textContent();
  check(activity.includes("Squash-merged PR #412 into main"), "the feed has the merge");
  check(
    activity.includes("Approved on OnCall HUD from Demo G2 (device demo-g2)."),
    "the merge commit names the glasses",
  );
  check(activity.includes("Wrote the post-mortem for INC-204 in Notion"), "the post-mortem");
  const events = await testId("activity").locator(":scope > li").count();
  check(errors.length === 0, `no console errors (${events} activity events)\n${errors.join("\n")}`);
  await page.close();
}

const browser = await chromium.launch();
const temporary = mkdtempSync(join(tmpdir(), "sim-check-"));
let failed = false;
try {
  process.env.VITE_CACHE_DIR = "node_modules/.vite-sim";
  const dev = await createServer({
    root,
    configFile,
    logLevel: "warn",
    server: { port: 5311, strictPort: true },
  });
  await dev.listen();
  try {
    console.log("dev server, http://127.0.0.1:5311");
    await storyA(browser, `http://127.0.0.1:5311/sandbox/sim.html${query}`);
  } finally {
    await dev.close();
  }

  const outDir = join(temporary, "dist");
  await build({
    root,
    configFile,
    logLevel: "warn",
    build: { outDir, emptyOutDir: true, rollupOptions: { input: join(root, "sandbox/sim.html") } },
  });
  const served = await preview({
    root,
    configFile,
    logLevel: "warn",
    build: { outDir },
    preview: { port: 5321, strictPort: true, host: "127.0.0.1" },
  });
  try {
    console.log("production build, http://127.0.0.1:5321");
    await storyA(browser, `http://127.0.0.1:5321/sandbox/sim.html${query}`);
  } finally {
    await new Promise((resolve) => served.httpServer.close(resolve));
  }
} catch (error) {
  failed = true;
  console.error(`FAIL ${error instanceof Error ? error.message : error}`);
} finally {
  await browser.close();
  rmSync(temporary, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
