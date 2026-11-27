// Exercises both Notion ports against the real workspace and leaves one smoke-test page.
import { loadNotionConfig } from "../src/config";
import { FAKE_ROOT_CAUSE } from "../src/fakes";
import { NotionClient, plainText } from "../src/notion/client";
import { NotionIncidentLog } from "../src/notion/incident-log";
import { NotionRunbooks } from "../src/notion/runbooks";
import { INCIDENT, requireDatabases } from "../src/notion/workspace";
import { sampleQueued, sampleResolved } from "../src/samples";
import { loadFixtureAlert } from "../src/sentry";

const QUERY =
  "TypeError: Cannot read properties of undefined (reading 'price') firstItemPromotion src/checkout.ts";
const SMOKE_ID = "Smoke test";

const config = loadNotionConfig(process.env);
if (!config) {
  console.error(
    "NOTION_TOKEN and NOTION_PARENT_PAGE_ID are required. Set them in oncall-hud/.env.",
  );
  process.exit(1);
}
const client = new NotionClient({ token: config.token });
const lookup = requireDatabases(client, config.parentPageId);
const databases = () => lookup;
const { incidentLog: logDatabase } = await lookup;

const [top] = await new NotionRunbooks({ client, databases }).search(QUERY);
if (!top) throw new Error("No runbook matched the TypeError query");
console.log(`Top runbook: ${top.title}`);
for (const [index, step] of top.steps.entries()) console.log(`  ${index + 1}. ${step}`);

const resolvedAt = Date.now();
const openedAt = resolvedAt - 102_000;
const alert = loadFixtureAlert();
const queued = sampleQueued(alert, openedAt, SMOKE_ID);
const resolved = {
  ...sampleResolved(
    alert,
    { openedAt, mergedAt: resolvedAt - 60_000, resolvedAt },
    { runbook: { ...top, checkedSteps: [0, 1, 2] } },
  ),
  incidentId: SMOKE_ID,
};

const log = new NotionIncidentLog({ client, databases });
const { pageId } = await log.createIncident(queued);
await log.writePostMortem(resolved, {
  mttrMs: resolvedAt - openedAt,
  rootCause: FAKE_ROOT_CAUSE,
  watchMs: 60_000,
});

const page = await client.retrievePage(pageId);
const status = page.properties[INCIDENT.status]?.status?.name;
const mttr = plainText(page.properties[INCIDENT.mttr]?.rich_text ?? []);
const types = (await client.listChildren(pageId)).map((block) => block.type);
const counts = new Map<string, number>();
for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
console.log(`Status: ${status}  MTTR: ${mttr}`);
console.log(`Blocks: ${[...counts].map(([type, count]) => `${type}×${count}`).join(" ")}`);
const problems = [
  status === "Resolved" ? undefined : `status is ${status}`,
  mttr === "1 min 42 s" ? undefined : `MTTR is "${mttr}"`,
  ...["callout", "heading_2", "bulleted_list_item", "to_do"].map((type) =>
    types.includes(type) ? undefined : `no ${type} block`,
  ),
].filter((problem) => problem !== undefined);

const earlier = (await client.queryDataSource(logDatabase.dataSourceId)).filter(
  (row) =>
    row.id !== pageId &&
    plainText(row.properties[INCIDENT.title]?.title ?? []).startsWith(SMOKE_ID),
);
for (const row of earlier) await client.updatePage(row.id, { in_trash: true });
if (earlier.length > 0) console.log(`Moved ${earlier.length} earlier smoke-test page(s) to trash`);

console.log(`Page: ${page.url}`);
if (problems.length > 0) {
  console.error(`Smoke test failed: ${problems.join("; ")}`);
  process.exit(1);
}
console.log("Smoke test passed");
