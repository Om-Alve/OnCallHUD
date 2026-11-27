import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtraRoute, Snapshot } from "./hub";
import { ARTIFACTS_DIR, AUTOMATION_PORT, type InputAction, type Rig, runScenario } from "./rig";

type Command = { id: number; op: string; args: Record<string, unknown> };
type ProbeLine = { id: number; op: string; ok: boolean; value?: unknown; error?: string };

const queue: Command[] = [];
const commandRoute: ExtraRoute = (req, res) => {
  const url = new URL(req.url ?? "/", "http://hub");
  if (url.pathname !== "/probe/next") return false;
  const after = Number(url.searchParams.get("after") ?? 0);
  const next = queue.find((c) => c.id > after);
  if (next === undefined) {
    res.statusCode = 204;
    res.end();
  } else {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(next));
  }
  return true;
};

const snapshot: Snapshot = {
  type: "BOARD",
  serverTime: Date.now(),
  services: [],
  agents: { running: 0, max: 2 },
  incidents: [],
  recent: [],
};
const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function lineOf<T>(message: string, prefix: string): T | null {
  return message.startsWith(prefix) ? (JSON.parse(message.slice(prefix.length)) as T) : null;
}

async function run(rig: Rig, op: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const id = queue.length + 1;
  const since = await rig.mark();
  queue.push({ id, op, args });
  const line = await rig.waitFor(`probe command ${id} ${op}`, async () =>
    (await rig.console(since))
      .map((e) => lineOf<ProbeLine>(e.message, "[probe] "))
      .find((p) => p?.id === id),
  );
  if (!line.ok) throw new Error(`probe ${op} failed: ${line.error}`);
  return line.value;
}

/** Sends each action and returns the "[evt]" and "[cursor]" lines it produced. */
async function events(rig: Rig, actions: InputAction[], settleMs = 700) {
  const out: { action: InputAction; lines: unknown[] }[] = [];
  for (const action of actions) {
    const since = await rig.mark();
    await rig.input(action);
    await sleep(settleMs);
    const lines = (await rig.console(since)).flatMap((e): unknown[] => {
      const evt = lineOf<unknown>(e.message, "[evt] ");
      if (evt !== null) return [{ evt }];
      const cursor = lineOf<unknown>(e.message, "[cursor] ");
      return cursor === null ? [] : [{ cursor }];
    });
    out.push({ action, lines });
  }
  return out;
}

async function hold(rig: Rig, ms: number) {
  const since = await rig.mark();
  const sentAt = Date.now();
  await rig.input("long_press");
  await sleep(ms);
  await rig.input("long_press_release");
  const releasedAfterMs = Date.now() - sentAt;
  await sleep(500);
  const lines = (await rig.console(since)).flatMap((e) => {
    const evt = lineOf<unknown>(e.message, "[evt] ");
    return evt === null ? [] : [evt];
  });
  return { heldMs: ms, releasedAfterMs, lines };
}

async function shoot(rig: Rig, name: string): Promise<string> {
  const file = await rig.screenshot(name);
  console.log(`  shot ${file}`);
  return file;
}

async function sameAsSettled(name: string): Promise<boolean> {
  const fetchPng = async () =>
    Buffer.from(
      await (
        await fetch(`http://127.0.0.1:${AUTOMATION_PORT}/api/screenshot/glasses`)
      ).arrayBuffer(),
    );
  const immediate = await fetchPng();
  await sleep(600);
  const settled = await fetchPng();
  writeFileSync(join(ARTIFACTS_DIR, `${name}-immediate.png`), immediate);
  writeFileSync(join(ARTIFACTS_DIR, `${name}-settled.png`), settled);
  return immediate.equals(settled);
}

await runScenario(
  "sim:probe",
  { path: "/probe.html", snapshot, extraRoute: commandRoute },
  async (rig) => {
    await rig.waitFor("the probe page to start", async () =>
      (await rig.console()).some((e) => e.message.startsWith('[probe] {"id":0')),
    );

    results.createList = await run(rig, "cockpit", { menu: "list" });
    results.createFlickerFree = await sameAsSettled("probe-create");
    await shoot(rig, "probe-cockpit-before-image");

    results.imageGray8 = await run(rig, "image", { format: "gray8", series: "a" });
    await shoot(rig, "probe-image-gray8");
    results.imagePng = await run(rig, "image", { format: "png", series: "b" });
    await shoot(rig, "probe-image-png");
    results.imageGray4 = await run(rig, "image", { format: "gray4", series: "c" });
    await shoot(rig, "probe-image-gray4");
    results.imageGray8Uint8Array = await run(rig, "image", { format: "gray8-u8", series: "a" });
    await shoot(rig, "probe-image-gray8-u8");

    results.upgradeBesideImage = await run(rig, "upgrade", {
      id: 3,
      name: "cause",
      content: "CAUSE  upgraded text, image kept?",
    });
    await shoot(rig, "probe-after-upgrade");
    results.rebuildSame = await run(rig, "rebuild_same");
    results.rebuildFlickerFree = await sameAsSettled("probe-rebuild");
    await shoot(rig, "probe-after-rebuild");
    await run(rig, "image", { format: "gray8", series: "a" });
    await shoot(rig, "probe-cockpit-list");

    results.listEvents = await events(rig, ["down", "down", "up", "click", "double_click"]);
    await shoot(rig, "probe-list-after-input");
    results.listRebuildKeepsSelection = await run(rig, "rebuild_same");
    await run(rig, "image", { format: "gray8", series: "a" });
    await shoot(rig, "probe-list-after-rebuild");
    results.listClickAfterRebuild = await events(rig, ["click"]);
    results.listHold = await hold(rig, 2200);

    results.createText = await run(rig, "cockpit", { menu: "text" });
    await run(rig, "image", { format: "gray8", series: "a" });
    await shoot(rig, "probe-cockpit-text");
    results.textEvents = await events(rig, ["down", "down", "up", "click", "double_click"]);
    await shoot(rig, "probe-text-after-input");
    results.textHold = await hold(rig, 2200);

    const upgrades: unknown[] = [];
    const rebuilds: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      upgrades.push(
        await run(rig, "upgrade", { id: 3, name: "cause", content: `CAUSE  timing run ${i}` }),
      );
      rebuilds.push(await run(rig, "rebuild_same"));
    }
    results.upgradeTimings = upgrades;
    results.rebuildTimings = rebuilds;

    results.glyphs = await run(rig, "glyphs");
    await shoot(rig, "probe-glyphs");
    results.metrics = await run(rig, "metrics");
    await shoot(rig, "probe-metrics");
    results.frames = await run(rig, "frames");
    await shoot(rig, "probe-frames");

    // Last, because the simulator's context menu overlay stays on screen until dismissed.
    await run(rig, "cockpit", { menu: "text" });
    await run(rig, "image", { format: "gray8", series: "a" });
    results.contextMenu = await events(rig, ["context_menu"], 1000);
    await shoot(rig, "probe-context-menu");
    results.contextMenuDismiss = await events(rig, ["double_click"], 1000);
    await shoot(rig, "probe-context-menu-after-double-click");
    results.contextMenuClick = await events(rig, ["click"], 1000);
    await shoot(rig, "probe-context-menu-after-click");

    const file = join(ARTIFACTS_DIR, "probe-results.json");
    writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
    rig.pass(`wrote ${file}`);
  },
);
