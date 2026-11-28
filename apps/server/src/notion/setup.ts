import { type Block, bold, heading3, numbered, paragraph, rich } from "./blocks";
import { type NotionClient, plainText } from "./client";
import { RUNBOOK_SEEDS, type RunbookSeed } from "./seed-runbooks";
import {
  ABOUT_HEADING,
  type DatabaseRef,
  findDatabases,
  INCIDENT_LOG_TITLE,
  INCIDENT_PROPERTIES,
  RUNBOOK,
  RUNBOOK_PROPERTIES,
  RUNBOOKS_TITLE,
} from "./workspace";

const INTRO = [
  "OnCall HUD keeps its on-call records here.",
  "Runbooks holds the step-by-step guides the remediation agent searches when a Sentry alert fires. The steps of the runbook it matches show on the Even G2 lens as a checklist.",
  "Incident Log gets a row for every incident the moment it opens. When the on-call engineer approves a fix from their glasses, OnCall HUD writes the post-mortem into that row's page.",
];

interface DatabaseSpec {
  title: string;
  emoji: string;
  description: string;
  properties: Record<string, object>;
}

const DATABASES: DatabaseSpec[] = [
  {
    title: RUNBOOKS_TITLE,
    emoji: "📘",
    description: "Step-by-step guides, matched to incidents by service and failure signature.",
    properties: RUNBOOK_PROPERTIES,
  },
  {
    title: INCIDENT_LOG_TITLE,
    emoji: "🚨",
    description:
      "One row per incident: opened when Sentry alerts, closed with a post-mortem when the fix is approved on Even G2.",
    properties: INCIDENT_PROPERTIES,
  },
];

export interface SetupReport {
  created: string[];
  runbooks: DatabaseRef;
  incidentLog: DatabaseRef;
}

/** Creates whatever is missing under the parent page. Safe to run any number of times. */
export async function setupNotion(
  client: NotionClient,
  parentPageId: string,
): Promise<SetupReport> {
  const created: string[] = [];
  if (await writeIntro(client, parentPageId)) created.push("intro text on the parent page");

  const found = await findDatabases(
    client,
    parentPageId,
    DATABASES.map((spec) => spec.title),
  );
  for (const spec of DATABASES) {
    const existing = found.get(spec.title);
    if (existing) {
      const added = await addMissingProperties(client, existing, spec);
      if (added.length > 0) created.push(`${spec.title} properties: ${added.join(", ")}`);
      continue;
    }
    const database = await client.createDatabase({
      parent: { type: "page_id", page_id: parentPageId },
      title: rich([spec.title]),
      description: rich([spec.description]),
      icon: { type: "emoji", emoji: spec.emoji },
      is_inline: false,
      initial_data_source: { properties: spec.properties },
    });
    const dataSource = database.data_sources[0];
    if (!dataSource) throw new Error(`Notion created ${spec.title} without a data source`);
    found.set(spec.title, {
      databaseId: database.id,
      dataSourceId: dataSource.id,
      url: database.url,
    });
    created.push(`${spec.title} database`);
  }
  const runbooks = found.get(RUNBOOKS_TITLE);
  const incidentLog = found.get(INCIDENT_LOG_TITLE);
  if (!runbooks || !incidentLog) throw new Error("Notion databases vanished during setup");

  for (const title of await seedRunbooks(client, runbooks)) created.push(`runbook "${title}"`);
  return { created, runbooks, incidentLog };
}

async function writeIntro(client: NotionClient, parentPageId: string): Promise<boolean> {
  const children = await client.listChildren(parentPageId);
  const texts = children.map((block) =>
    block.paragraph ? plainText(block.paragraph.rich_text) : undefined,
  );
  if (texts.includes(INTRO[0])) return false;
  for (const [index, block] of children.entries()) {
    if (texts[index] === "") await client.deleteBlock(block.id);
  }
  await client.appendChildren(
    parentPageId,
    INTRO.map((line) => paragraph(line)),
    { type: "start" },
  );
  return true;
}

async function addMissingProperties(
  client: NotionClient,
  database: DatabaseRef,
  spec: DatabaseSpec,
): Promise<string[]> {
  const dataSource = await client.retrieveDataSource(database.dataSourceId);
  const missing = Object.entries(spec.properties).filter(
    ([name, config]) =>
      !(name in dataSource.properties) &&
      // The title property always exists, possibly under Notion's default name.
      !("title" in config),
  );
  if (missing.length === 0) return [];
  await client.updateDataSource(database.dataSourceId, {
    properties: Object.fromEntries(missing),
  });
  return missing.map(([name]) => name);
}

function runbookBody(seed: RunbookSeed): Block[] {
  return [
    ...(seed.about ? [heading3(ABOUT_HEADING), paragraph(seed.about)] : []),
    heading3("When to use"),
    paragraph(seed.whenToUse),
    heading3("Steps"),
    ...seed.steps.map((step) => numbered(step)),
    heading3("Escalate"),
    paragraph(bold("Stop and escalate: "), seed.escalation),
  ];
}

async function seedRunbooks(client: NotionClient, runbooks: DatabaseRef): Promise<string[]> {
  const pages = await client.queryDataSource(runbooks.dataSourceId);
  const existing = new Set(
    pages.map((page) => plainText(page.properties[RUNBOOK.title]?.title ?? [])),
  );
  const created: string[] = [];
  for (const seed of RUNBOOK_SEEDS) {
    if (existing.has(seed.title)) continue;
    await client.createPage({
      parent: { type: "data_source_id", data_source_id: runbooks.dataSourceId },
      icon: { type: "emoji", emoji: "📕" },
      properties: {
        [RUNBOOK.title]: { title: rich([seed.title]) },
        [RUNBOOK.service]: { select: { name: seed.service } },
        [RUNBOOK.severity]: { select: { name: seed.severity } },
        [RUNBOOK.signatures]: { multi_select: seed.signatures.map((name) => ({ name })) },
      },
      children: runbookBody(seed),
    });
    created.push(seed.title);
  }
  return created;
}
