import type { NotionClient } from "./client";

export const RUNBOOKS_TITLE = "Runbooks";
export const INCIDENT_LOG_TITLE = "Incident Log";
const SETUP_COMMAND = "pnpm --filter @oncall-hud/server notion:setup";

/** The heading of a runbook page's description of its service. */
export const ABOUT_HEADING = "About the service";

export const RUNBOOK = {
  title: "Runbook",
  service: "Service",
  signatures: "Signatures",
  severity: "Severity",
} as const;

export const INCIDENT = {
  title: "Incident",
  status: "Status",
  severity: "Severity",
  service: "Service",
  sentry: "Sentry issue",
  pullRequest: "Pull request",
  opened: "Opened",
  resolved: "Resolved",
  mttr: "MTTR",
  rootCause: "Root cause",
} as const;

export type IncidentStatus = "Triaging" | "Resolved" | "Escalated" | "Needs human";

const SERVICE_OPTIONS = [
  { name: "checkout-api", color: "blue" },
  { name: "payments-api", color: "purple" },
  { name: "auth-api", color: "pink" },
  { name: "worker", color: "brown" },
];

const SEVERITY_OPTIONS = [
  { name: "P1", color: "red" },
  { name: "P2", color: "orange" },
];

export const RUNBOOK_PROPERTIES = {
  [RUNBOOK.title]: { title: {} },
  [RUNBOOK.service]: { select: { options: SERVICE_OPTIONS } },
  [RUNBOOK.severity]: { select: { options: SEVERITY_OPTIONS } },
  [RUNBOOK.signatures]: { multi_select: { options: [] } },
};

export const INCIDENT_PROPERTIES = {
  [INCIDENT.title]: { title: {} },
  [INCIDENT.status]: {
    status: {
      options: [
        { name: "Needs human", color: "orange", group: "To-do" },
        { name: "Triaging", color: "blue", group: "In progress" },
        { name: "Escalated", color: "red", group: "In progress" },
        { name: "Resolved", color: "green", group: "Complete" },
      ],
    },
  },
  [INCIDENT.severity]: { select: { options: SEVERITY_OPTIONS } },
  [INCIDENT.service]: { select: { options: SERVICE_OPTIONS } },
  [INCIDENT.opened]: { date: {} },
  [INCIDENT.resolved]: { date: {} },
  [INCIDENT.mttr]: { rich_text: {} },
  [INCIDENT.rootCause]: { rich_text: {} },
  [INCIDENT.sentry]: { url: {} },
  [INCIDENT.pullRequest]: { url: {} },
};

export interface DatabaseRef {
  databaseId: string;
  dataSourceId: string;
  url: string;
}

export interface Databases {
  runbooks: DatabaseRef;
  incidentLog: DatabaseRef;
}

/** Finds databases by title among the parent page's direct children. */
export async function findDatabases(
  client: NotionClient,
  parentPageId: string,
  titles: string[],
): Promise<Map<string, DatabaseRef>> {
  const found = new Map<string, DatabaseRef>();
  for (const block of await client.listChildren(parentPageId)) {
    const title = block.child_database?.title;
    if (title === undefined || !titles.includes(title) || found.has(title)) continue;
    const database = await client.retrieveDatabase(block.id);
    const dataSource = database.data_sources[0];
    if (!dataSource) continue;
    found.set(title, { databaseId: database.id, dataSourceId: dataSource.id, url: database.url });
  }
  return found;
}

export async function requireDatabases(
  client: NotionClient,
  parentPageId: string,
): Promise<Databases> {
  const found = await findDatabases(client, parentPageId, [RUNBOOKS_TITLE, INCIDENT_LOG_TITLE]);
  const runbooks = found.get(RUNBOOKS_TITLE);
  const incidentLog = found.get(INCIDENT_LOG_TITLE);
  const missing = [
    runbooks ? undefined : `"${RUNBOOKS_TITLE}"`,
    incidentLog ? undefined : `"${INCIDENT_LOG_TITLE}"`,
  ].filter((name) => name !== undefined);
  if (!runbooks || !incidentLog) {
    throw new Error(
      `Notion database ${missing.join(" and ")} not found under the parent page. Run \`${SETUP_COMMAND}\`.`,
    );
  }
  return { runbooks, incidentLog };
}

/** One lookup shared by both adapters, started once and reused. */
export function lazyDatabases(
  client: NotionClient,
  parentPageId: string,
): () => Promise<Databases> {
  let pending: Promise<Databases> | undefined;
  return () => {
    pending ??= requireDatabases(client, parentPageId).catch((error) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
