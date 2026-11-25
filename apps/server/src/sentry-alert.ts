import { z } from "zod";

export const ALERT_NAME = "OnCall HUD: page the agent";

/** The body of the issue alert (a Sentry "workflow") that pages the integration. */
export function alertWorkflow(detectorId: string, integrationSlug: string) {
  return {
    name: ALERT_NAME,
    enabled: true,
    environment: null,
    detectorIds: [detectorId],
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
            // Sentry lists an alertable internal integration as a service of the webhook action,
            // which delivers the event to it as an event_alert.
            type: "webhook",
            data: {},
            config: { targetType: null, targetIdentifier: integrationSlug, targetDisplay: null },
          },
        ],
      },
    ],
  };
}

const WorkflowSchema = z.object({
  enabled: z.boolean(),
  detectorIds: z.array(z.string()),
  config: z.object({ frequency: z.number().nullish() }),
  triggers: z
    .object({
      logicType: z.string(),
      conditions: z.array(z.object({ type: z.string() })),
    })
    .nullish(),
  actionFilters: z.array(
    z.object({
      actions: z.array(
        z.object({
          type: z.string(),
          config: z.object({ targetIdentifier: z.string().nullish() }),
        }),
      ),
    }),
  ),
});

function summary(workflow: z.infer<typeof WorkflowSchema>): Record<string, string> {
  return {
    enabled: String(workflow.enabled),
    detectors: [...workflow.detectorIds].sort().join(","),
    frequency: String(workflow.config.frequency ?? ""),
    triggers: `${workflow.triggers?.logicType}:${(workflow.triggers?.conditions ?? [])
      .map((condition) => condition.type)
      .sort()
      .join(",")}`,
    actions: workflow.actionFilters
      .flatMap((filter) => filter.actions)
      .map((action) => `${action.type}:${action.config.targetIdentifier ?? ""}`)
      .sort()
      .join(","),
  };
}

/** Names each part of an existing alert that differs from the wanted one; empty when it matches. */
export function alertDifferences(
  existing: unknown,
  wanted: ReturnType<typeof alertWorkflow>,
): string[] {
  const have = summary(WorkflowSchema.parse(existing));
  const want = summary(WorkflowSchema.parse(wanted));
  return Object.keys(want).filter((key) => have[key] !== want[key]);
}
