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
  /** Resolves once both databases are found; rejects with a message that names notion:setup. */
  ready(): Promise<void>;
}

const built = new WeakMap<NotionConfig, NotionAdapters>();

/** Both ports share one client and one database lookup. */
export function notionAdapters(
  config: NotionConfig,
  log: (message: string, error?: unknown) => void,
): NotionAdapters {
  const existing = built.get(config);
  if (existing) return existing;
  const client = new NotionClient({ token: config.token });
  const databases = lazyDatabases(client, config.parentPageId);
  const adapters = {
    ready: async () => {
      await databases();
      log("notion: found the Runbooks and Incident Log databases");
    },
    incidentLog: new NotionIncidentLog({ client, databases }),
    runbooks: new NotionRunbooks({ client, databases }),
  };
  built.set(config, adapters);
  return adapters;
}
