import type { Incident } from "@oncall-hud/protocol";
import type { IncidentLog, NeedsHumanReason, PostMortemDetails } from "../ports";
import { bold, callout, dateMention, type Inline, link, rich } from "./blocks";
import type { NotionClient } from "./client";
import { formatDuration, postMortemBlocks } from "./post-mortem";
import { type Databases, INCIDENT, type IncidentStatus } from "./workspace";

const property = {
  title: (content: string) => ({ title: rich([content]) }),
  text: (content: string) => ({ rich_text: rich([content]) }),
  status: (name: IncidentStatus) => ({ status: { name } }),
  select: (name: string) => ({ select: { name } }),
  date: (ms: number) => ({ date: { start: new Date(ms).toISOString() } }),
  url: (url: string) => ({ url: url.length > 0 ? url : null }),
};

const emoji = (value: string) => ({ type: "emoji", emoji: value });

export function incidentTitle(incident: Incident): string {
  return `${incident.incidentId} · ${incident.service}`;
}

export class NotionIncidentLog implements IncidentLog {
  // The incident service may close an incident before its row exists, and does not promise
  // to pass the page id back, so later calls wait on the creation started here.
  private readonly pages = new Map<string, Promise<string>>();

  constructor(
    private readonly options: {
      client: NotionClient;
      databases: () => Promise<Databases>;
      now?: () => number;
      /** Zone of the post-mortem's clock times; the server's own by default. */
      timeZone?: string;
    },
  ) {}

  async createIncident(incident: Incident): Promise<{ pageId: string }> {
    return { pageId: await this.create(incident) };
  }

  async markNeedsHuman(
    incident: Incident,
    { reason }: { reason: NeedsHumanReason },
  ): Promise<void> {
    const pageId = await this.page(incident);
    const { client } = this.options;
    const at = incident.phase === "escalated" ? incident.escalatedAt : this.now();
    if (reason === "rejected" && "diagnosis" in incident) {
      const pr = incident.diagnosis.pullRequest;
      await client.updatePage(pageId, {
        icon: emoji("⛔"),
        properties: {
          [INCIDENT.status]: property.status("Escalated"),
          [INCIDENT.pullRequest]: property.url(pr.url),
        },
      });
      await this.note(pageId, "⛔", "red_background", [
        bold("Escalated. "),
        "The proposed fix in ",
        link(`PR #${pr.number}`, pr.url),
        " was rejected from Even G2 glasses at ",
        dateMention(at),
        ` and the PR was closed. The agent's suspected cause was “${incident.diagnosis.rootCauseOneLiner}”. A backup engineer was paged for manual triage.`,
      ]);
      return;
    }
    const failure = incident.phase === "failed" ? incident.reason : "no reason was given";
    await client.updatePage(pageId, {
      icon: emoji("🆘"),
      properties: { [INCIDENT.status]: property.status("Needs human") },
    });
    await this.note(pageId, "🆘", "orange_background", [
      bold("Needs a human. "),
      "The Claude agent could not produce a fix at ",
      dateMention(at),
      `: ${failure}. A backup engineer was paged to take over.`,
    ]);
  }

  async writePostMortem(incident: Incident, details: PostMortemDetails): Promise<void> {
    if (incident.phase !== "resolved") {
      throw new Error(`${incident.incidentId} is ${incident.phase}, not resolved`);
    }
    const pageId = await this.page(incident);
    const { client } = this.options;
    await client.updatePage(pageId, {
      icon: emoji("✅"),
      properties: {
        [INCIDENT.status]: property.status("Resolved"),
        [INCIDENT.resolved]: property.date(incident.resolvedAt),
        [INCIDENT.mttr]: property.text(formatDuration(details.mttrMs)),
        [INCIDENT.pullRequest]: property.url(incident.diagnosis.pullRequest.url),
        [INCIDENT.rootCause]: property.text(incident.diagnosis.rootCauseOneLiner),
      },
    });
    await client.appendChildren(
      pageId,
      postMortemBlocks(incident, { ...details, timeZone: this.options.timeZone }),
    );
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async note(pageId: string, icon: string, color: string, parts: Inline[]): Promise<void> {
    await this.options.client.appendChildren(pageId, [callout(icon, color, ...parts)]);
  }

  private create(incident: Incident): Promise<string> {
    const pageId = this.insertRow(incident);
    this.pages.set(incident.incidentId, pageId);
    return pageId;
  }

  private page(incident: Incident): Promise<string> {
    const pending = this.pages.get(incident.incidentId);
    if (!pending) {
      return incident.notionIncidentPageId
        ? Promise.resolve(incident.notionIncidentPageId)
        : this.create(incident);
    }
    return pending.catch(() =>
      // Whoever sees the failed creation first retries it; everyone else waits on that retry.
      this.pages.get(incident.incidentId) === pending ? this.create(incident) : this.page(incident),
    );
  }

  private async insertRow(incident: Incident): Promise<string> {
    const { incidentLog } = await this.options.databases();
    const page = await this.options.client.createPage({
      parent: { type: "data_source_id", data_source_id: incidentLog.dataSourceId },
      icon: emoji("🚨"),
      properties: {
        [INCIDENT.title]: property.title(incidentTitle(incident)),
        [INCIDENT.status]: property.status("Triaging"),
        [INCIDENT.severity]: property.select(incident.severity),
        [INCIDENT.service]: property.select(incident.service),
        [INCIDENT.sentry]: property.url(incident.sentryIssueUrl),
        [INCIDENT.opened]: property.date(incident.openedAt),
      },
    });
    return page.id;
  }
}
