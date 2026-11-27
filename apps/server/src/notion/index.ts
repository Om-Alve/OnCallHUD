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

/** Both ports share one client and one database lookup. */
export function notionAdapters(
  config: NotionConfig,
  log: (message: string, error?: unknown) => void,
): NotionAdapters {
  const client = new NotionClient({ token: config.token });
  const databases = lazyDatabases(client, config.parentPageId);
  return {
    ready: async () => {
      await databases();
      log("notion: found the Runbooks and Incident Log databases");
    },
    incidentLog: new NotionIncidentLog({ client, databases }),
    runbooks: new NotionRunbooks({ client, databases }),
  };
}
