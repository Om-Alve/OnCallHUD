import { NotionClient } from "./client";
import { NotionIncidentLog } from "./incident-log";
import { NotionRunbooks } from "./runbooks";
import { lazyDatabases } from "./workspace";

export interface NotionConfig {
  token: string;
  parentPageId: string;
}

export interface NotionAdapters {
  incidentLog: NotionIncidentLog;
  runbooks: NotionRunbooks;
}

const built = new WeakMap<NotionConfig, NotionAdapters>();

/**
 * Both ports share one client and one database lookup. The lookup starts now so a missing
 * database is reported at startup, not when the first alert arrives.
 */
export function notionAdapters(
  config: NotionConfig,
  log: (message: string, error?: unknown) => void,
): NotionAdapters {
  const existing = built.get(config);
  if (existing) return existing;
  const client = new NotionClient({ token: config.token });
  const databases = lazyDatabases(client, config.parentPageId);
  databases().then(
    () => log("notion: found the Runbooks and Incident Log databases"),
    (error) => log(`notion: ${error instanceof Error ? error.message : String(error)}`),
  );
  const adapters = {
    incidentLog: new NotionIncidentLog({ client, databases }),
    runbooks: new NotionRunbooks({ client, databases }),
  };
  built.set(config, adapters);
  return adapters;
}
