import { loadNotionConfig } from "../src/config";
import { NotionClient } from "../src/notion/client";
import { setupNotion } from "../src/notion/setup";

const config = loadNotionConfig(process.env);
if (!config) {
  console.error(
    "NOTION_TOKEN and NOTION_PARENT_PAGE_ID are required. Set them in oncall-hud/.env.",
  );
  process.exit(1);
}

const report = await setupNotion(new NotionClient({ token: config.token }), config.parentPageId);
if (report.created.length === 0) {
  console.log("Nothing created: the Notion workspace is already set up.");
} else {
  for (const item of report.created) console.log(`created ${item}`);
}
console.log(`Runbooks:     ${report.runbooks.url}`);
console.log(`Incident Log: ${report.incidentLog.url}`);
