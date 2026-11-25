// Creates, or finds by name, the "OnCall HUD" internal integration and the issue alert that
// pages it, then stores the integration's secret and token in oncall-hud/.env. Safe to rerun.
import { ENV_FILE, readEnvValue, writeEnvValues } from "./env-file";
import {
  findIntegration,
  INTEGRATION_NAME,
  PLACEHOLDER_WEBHOOK,
  SENTRY_API,
  SentryAdmin,
  SentryApiError,
  type SentryApp,
} from "./sentry-admin";

// event:read covers events, issue lists and event stats; event:write resolves issues;
// event:admin deletes them. Sentry requires each scope's lower levels to be listed too.
const SCOPES = ["event:read", "event:write", "event:admin"];
const ALERT_NAME = "OnCall HUD: page the agent";

const org = process.env.SENTRY_ORG || "none-w04";
const project = process.env.SENTRY_PROJECT || "checkout-api";
const admin = new SentryAdmin();
const created: string[] = [];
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
    created.push(`internal integration "${INTEGRATION_NAME}" (${app.slug})`);
    return app;
  }
  if (existing.isAlertable && sameScopes(existing)) return existing;
  const updated = await admin.request<SentryApp>("PUT", `sentry-apps/${existing.slug}/`, {
    name: INTEGRATION_NAME,
    isAlertable: true,
    scopes: SCOPES,
    events: [],
    webhookUrl: existing.webhookUrl ?? PLACEHOLDER_WEBHOOK,
  });
  console.log(`updated ${existing.slug}: alert actions on, scopes ${SCOPES.join(" ")}`);
  return updated;
}

async function storeSecret(app: SentryApp): Promise<void> {
  const details = await admin.request<SentryApp>("GET", `sentry-apps/${app.slug}/`);
  const secret = details.clientSecret;
  if (!secret || /^\*+$/.test(secret)) {
    throw new Error(
      `Sentry no longer shows the client secret of ${app.slug}. Copy it from Settings > Developer Settings > ${INTEGRATION_NAME} into SENTRY_WEBHOOK_SECRET.`,
    );
  }
  if (readEnvValue(ENV_FILE, "SENTRY_WEBHOOK_SECRET") === secret) return;
  writeEnvValues(ENV_FILE, { SENTRY_WEBHOOK_SECRET: secret });
  stored.push("SENTRY_WEBHOOK_SECRET");
}

interface ApiToken {
  id: string;
  token: string;
}

async function tokenWorks(token: string): Promise<boolean> {
  const response = await fetch(
    `${SENTRY_API}/api/0/projects/${org}/${project}/issues/?limit=1&query=is:unresolved`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return response.ok;
}

async function storeToken(app: SentryApp): Promise<void> {
  const current = readEnvValue(ENV_FILE, "SENTRY_AUTH_TOKEN");
  const tokens = await admin.request<ApiToken[]>("GET", `sentry-apps/${app.slug}/api-tokens/`);
  if (current && tokens.some((entry) => entry.token === current)) return;
  // Sentry shows a token in full only while it is new, so a stored one is checked by using it.
  if (current && (await tokenWorks(current))) return;
  let token = tokens.map((entry) => entry.token).find((value) => !value.includes("*"));
  if (!token) {
    token = (await admin.request<ApiToken>("POST", `sentry-apps/${app.slug}/api-tokens/`)).token;
    created.push(`an API token for ${app.slug}`);
  }
  writeEnvValues(ENV_FILE, { SENTRY_AUTH_TOKEN: token });
  stored.push("SENTRY_AUTH_TOKEN");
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
  sentryApp?: { id: string; name: string; installationUuid?: string };
}

async function ensureAlert(app: SentryApp): Promise<void> {
  const workflows = await admin.request<Workflow[]>(
    "GET",
    `organizations/${org}/workflows/?query=${encodeURIComponent(`"${ALERT_NAME}"`)}`,
  );
  const existing = workflows.find((workflow) => workflow.name === ALERT_NAME);
  if (existing) return;
  const { id: projectId } = await admin.request<{ id: string }>(
    "GET",
    `projects/${org}/${project}/`,
  );
  const detectors = await admin.request<Detector[]>(
    "GET",
    `organizations/${org}/detectors/?project=${projectId}`,
  );
  const errorDetector = detectors.find((detector) => detector.type === "error");
  if (!errorDetector) throw new Error(`${project} has no error detector to attach the alert to.`);
  const actions = await admin.request<AvailableAction[]>(
    "GET",
    `organizations/${org}/available-actions/`,
  );
  const action = actions.find(
    (entry) => entry.type === "sentry_app" && entry.sentryApp?.name === INTEGRATION_NAME,
  );
  if (!action?.sentryApp) {
    throw new Error(
      `Sentry offers no "${INTEGRATION_NAME}" alert action yet; available: ${actions
        .map((entry) => entry.sentryApp?.name ?? entry.type)
        .join(", ")}`,
    );
  }
  const workflow = await admin.request<Workflow>("POST", `organizations/${org}/workflows/`, {
    name: ALERT_NAME,
    enabled: true,
    environment: null,
    detectorIds: [errorDetector.id],
    // 0 minutes is the shortest interval: act every time a trigger matches.
    config: { frequency: 0 },
    triggers: {
      logicType: "any-short",
      conditions: [
        { type: "first_seen_event", comparison: true, conditionResult: true },
        { type: "regression_event", comparison: true, conditionResult: true },
      ],
    },
    actionFilters: [
      {
        logicType: "all",
        conditions: [],
        actions: [
          {
            type: "sentry_app",
            data: {},
            config: {
              targetType: "sentry_app",
              targetIdentifier: action.sentryApp.id,
              sentryAppIdentifier: "sentry_app_id",
            },
          },
        ],
      },
    ],
  });
  created.push(`alert "${ALERT_NAME}" (workflow ${workflow.id}) on ${project}`);
}

try {
  const app = await ensureIntegration();
  await storeSecret(app);
  await storeToken(app);
  await ensureAlert(app);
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

if (created.length === 0) console.log("Nothing created: Sentry is already set up.");
for (const item of created) console.log(`created ${item}`);
if (stored.length > 0) console.log(`wrote ${stored.join(" and ")} to ${ENV_FILE}`);
console.log("Server needs: SENTRY_WEBHOOK_SECRET, SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT");
console.log("Next: `pnpm demo:tunnel` points the integration's webhook at this machine.");
