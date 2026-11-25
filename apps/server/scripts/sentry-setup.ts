// Creates, or finds by name, the "OnCall HUD" internal integration and the issue alert that
// pages it, then stores what the server needs to verify webhooks and mint its own API tokens
// in oncall-hud/.env. Safe to rerun: a second run creates nothing and rewrites no value.
import { ALERT_NAME, alertDifferences, alertWorkflow } from "../src/sentry-alert";
import { ENV_FILE, readEnvValue, writeEnvValues } from "./env-file";
import {
  findIntegration,
  INTEGRATION_NAME,
  PLACEHOLDER_WEBHOOK,
  SentryAdmin,
  SentryApiError,
  type SentryApp,
} from "./sentry-admin";

// event:read covers events and issue lists, event:write resolves issues, event:admin deletes
// them, and org:read is what events-stats asks for. Sentry wants each scope's lower levels too.
const SCOPES = ["event:read", "event:write", "event:admin", "org:read"];

const org = process.env.SENTRY_ORG || "none-w04";
const project = process.env.SENTRY_PROJECT || "checkout-api";
const admin = new SentryAdmin();
const changes: string[] = [];
const stored: string[] = [];

function sameScopes(app: SentryApp): boolean {
  return [...app.scopes].sort().join(",") === [...SCOPES].sort().join(",");
}

async function ensureIntegration(): Promise<SentryApp> {
  const existing = await findIntegration(admin, org);
  if (!existing) {
    const app = await admin.request<SentryApp>("POST", "sentry-apps/", {
      name: INTEGRATION_NAME,
      organization: org,
      author: INTEGRATION_NAME,
      overview: "Pages the OnCall HUD remediation agent when checkout-api crashes.",
      isInternal: true,
      isAlertable: true,
      verifyInstall: false,
      scopes: SCOPES,
      events: [],
      webhookUrl: PLACEHOLDER_WEBHOOK,
      schema: {},
    });
    changes.push(`created internal integration "${INTEGRATION_NAME}" (${app.slug})`);
    return app;
  }
  if (existing.isAlertable && sameScopes(existing)) return existing;
  const updated = await admin.request<SentryApp>("PUT", `sentry-apps/${existing.slug}/`, {
    name: INTEGRATION_NAME,
    isAlertable: true,
    scopes: SCOPES,
    events: existing.events,
    webhookUrl: existing.webhookUrl ?? PLACEHOLDER_WEBHOOK,
  });
  changes.push(`updated ${existing.slug}: alert action on, scopes ${SCOPES.join(" ")}`);
  return updated;
}

interface Installation {
  uuid: string;
  app: { slug: string };
}

async function storeCredentials(app: SentryApp): Promise<void> {
  const details = await admin.request<SentryApp>("GET", `sentry-apps/${app.slug}/`);
  if (!details.clientId) throw new Error(`Sentry shows no client id for ${app.slug}.`);
  // Sentry shows the client secret only for a while after the integration is created.
  const shown = details.clientSecret && !/^\*+$/.test(details.clientSecret);
  const secret = shown ? details.clientSecret : readEnvValue(ENV_FILE, "SENTRY_WEBHOOK_SECRET");
  if (!secret) {
    throw new Error(
      `Sentry no longer shows the client secret of ${app.slug} and SENTRY_WEBHOOK_SECRET is empty. Rotate the secret under Settings > Developer Settings > ${INTEGRATION_NAME} and paste it into SENTRY_WEBHOOK_SECRET.`,
    );
  }
  const installations = await admin.request<Installation[]>(
    "GET",
    `organizations/${org}/sentry-app-installations/`,
  );
  const installation = installations.find((entry) => entry.app.slug === app.slug);
  if (!installation) throw new Error(`${app.slug} is not installed in ${org}.`);
  const values: Record<string, string> = {
    SENTRY_WEBHOOK_SECRET: secret,
    SENTRY_CLIENT_ID: details.clientId,
    SENTRY_INSTALLATION_ID: installation.uuid,
  };
  for (const [key, value] of Object.entries(values)) {
    if (readEnvValue(ENV_FILE, key) === value) delete values[key];
  }
  if (Object.keys(values).length === 0) return;
  writeEnvValues(ENV_FILE, values);
  stored.push(...Object.keys(values));
}

interface Workflow {
  id: string;
  name: string;
}
interface Detector {
  id: string;
  type: string;
}
interface AvailableAction {
  type: string;
  services?: { slug: string; name: string }[];
}

async function ensureAlert(app: SentryApp): Promise<string> {
  const { id: projectId } = await admin.request<{ id: string }>(
    "GET",
    `projects/${org}/${project}/`,
  );
  const detectors = await admin.request<Detector[]>(
    "GET",
    `organizations/${org}/detectors/?project=${projectId}`,
  );
  // Issue alerts hang off the project's issue stream detector, as Sentry's default alert does.
  const detector = detectors.find((entry) => entry.type === "issue_stream");
  if (!detector) throw new Error(`${project} has no issue stream detector to attach the alert to.`);
  const wanted = alertWorkflow(detector.id, app.slug);

  const workflows = await admin.request<Workflow[]>(
    "GET",
    `organizations/${org}/workflows/?query=${encodeURIComponent(`"${ALERT_NAME}"`)}`,
  );
  const existing = workflows.find((workflow) => workflow.name === ALERT_NAME);
  if (existing) {
    const full = await admin.request<unknown>(
      "GET",
      `organizations/${org}/workflows/${existing.id}/`,
    );
    const differences = alertDifferences(full, wanted);
    if (differences.length === 0) return existing.id;
    await admin.request("PUT", `organizations/${org}/workflows/${existing.id}/`, wanted);
    changes.push(
      `updated alert "${ALERT_NAME}" (workflow ${existing.id}): ${differences.join(", ")}`,
    );
    return existing.id;
  }

  const actions = await admin.request<AvailableAction[]>(
    "GET",
    `organizations/${org}/available-actions/`,
  );
  const offered = actions.some(
    (entry) =>
      entry.type === "webhook" && entry.services?.some((service) => service.slug === app.slug),
  );
  if (!offered) {
    throw new Error(
      `Sentry offers no "${INTEGRATION_NAME}" alert action; is the integration alertable? Available: ${actions
        .flatMap((entry) => entry.services?.map((service) => service.slug) ?? [entry.type])
        .join(", ")}`,
    );
  }
  const workflow = await admin.request<Workflow>("POST", `organizations/${org}/workflows/`, wanted);
  changes.push(`created alert "${ALERT_NAME}" (workflow ${workflow.id}) on ${project}`);
  return workflow.id;
}

try {
  const app = await ensureIntegration();
  await storeCredentials(app);
  const workflowId = await ensureAlert(app);
  if (changes.length === 0) console.log("Nothing changed: Sentry is already set up.");
  for (const change of changes) console.log(change);
  console.log(`Integration ${app.slug}, alert workflow ${workflowId}, project ${org}/${project}.`);
} catch (error) {
  if (error instanceof SentryApiError) {
    console.error(`Sentry refused: ${error.message}`);
    if (error.status === 403 && error.path === "sentry-apps/") {
      console.error(
        "Creating an integration needs org:write. Log the sentry CLI in again with that scope added, e.g. `sentry auth login --force --scope org:read,org:write,project:read,alerts:read,alerts:write,event:read`.",
      );
    }
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exit(1);
}

if (stored.length > 0) console.log(`wrote ${stored.join(", ")} to ${ENV_FILE}`);
console.log(
  "The server mints its own 8-hour integration tokens from SENTRY_CLIENT_ID, SENTRY_INSTALLATION_ID and SENTRY_WEBHOOK_SECRET; leave SENTRY_AUTH_TOKEN unset.",
);
console.log(
  "Server needs: SENTRY_WEBHOOK_SECRET, SENTRY_CLIENT_ID, SENTRY_INSTALLATION_ID, SENTRY_ORG, SENTRY_PROJECT",
);
console.log("Next: `pnpm demo:tunnel` points the integration's webhook at this machine.");
