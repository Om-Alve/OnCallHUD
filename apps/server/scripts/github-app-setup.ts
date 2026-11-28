// Creates the OnCall HUD GitHub App from its manifest, writes GITHUB_APP_ID, the private key file
// and GITHUB_APP_WEBHOOK_SECRET to oncall-hud/.env, waits for the owner to install the app on the
// repository and writes GITHUB_APP_INSTALLATION_ID. Rerun it to finish a run that stopped: an app
// already in .env is reused. Usage: github:app-setup [--repo owner/name] [--port 8797]
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseGitHubRepos } from "../src/config";
import { DEFAULT_SETUP_PORT, runAppSetup } from "../src/github-app-setup";
import { ENV_FILE, readEnvValue, writeEnvValues } from "./env-file";

const { values } = parseArgs({
  options: { repo: { type: "string" }, port: { type: "string" } },
});
// GITHUB_REPO may list several repositories; the app is set up for the first.
const listed = readEnvValue(ENV_FILE, "GITHUB_REPO");
const repo = values.repo ?? (listed ? parseGitHubRepos(listed).repo : undefined);
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error(
    "github:app-setup needs the repository as owner/name: set GITHUB_REPO in oncall-hud/.env or pass --repo.",
  );
  process.exit(1);
}
const port = Number(values.port ?? DEFAULT_SETUP_PORT);

try {
  await runAppSetup({
    repo,
    port,
    existing: {
      appId: readEnvValue(ENV_FILE, "GITHUB_APP_ID"),
      privateKeyFile: readEnvValue(ENV_FILE, "GITHUB_APP_PRIVATE_KEY_FILE"),
    },
    keyDir: join(homedir(), ".config", "oncall-hud"),
    saveEnv: (entries) =>
      writeEnvValues(ENV_FILE, { ...(listed ? {} : { GITHUB_REPO: repo }), ...entries }),
    print: (line) => console.log(line),
  });
  if (readEnvValue(ENV_FILE, "GITHUB_TOKEN")) {
    console.log("GITHUB_TOKEN is still in .env; the server ignores it now and you can delete it.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
