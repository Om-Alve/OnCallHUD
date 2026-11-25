// Exercises both Notion ports against the real workspace and leaves one smoke-test page.
import type { Incident, IncidentIn } from "@oncall-hud/protocol";
import { loadNotionConfig } from "../src/config";
import { FAKE_DIAGNOSIS } from "../src/fakes";
import { NotionClient, plainText } from "../src/notion/client";
import { NotionIncidentLog } from "../src/notion/incident-log";
import { NotionRunbooks } from "../src/notion/runbooks";
import { INCIDENT, requireDatabases } from "../src/notion/workspace";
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
const triaging: Incident = {
  incidentId: SMOKE_ID,
  service: "checkout-api",
  severity: "P1",
  sentryIssueUrl: loadFixtureAlert().issueUrl,
  errorRateSeries: [],
  openedAt,
  phase: "triaging",
  steps: [],
};
const resolved: IncidentIn<"resolved"> = {
  ...triaging,
  phase: "resolved",
  resolvedAt,
  diagnosis: {
    ...FAKE_DIAGNOSIS,
    pullRequest: { ...FAKE_DIAGNOSIS.pullRequest, status: "MERGED" },
    matchedRunbook: { ...top, checkedSteps: [0, 1, 2] },
  },
};

const log = new NotionIncidentLog({ client, databases });
const { pageId } = await log.createIncident(triaging);
await log.writePostMortem(resolved, { mttrMs: resolvedAt - openedAt });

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
