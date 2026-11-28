import type { RunbookMatch, Runbooks } from "../ports";
import { type BlockResponse, type NotionClient, type PageResponse, plainText } from "./client";
import { ABOUT_HEADING, type Databases, RUNBOOK } from "./workspace";

export interface Runbook extends RunbookMatch {
  service: string;
  signatures: string[];
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  "src",
  "ts",
  "js",
]);

// Below this a runbook shares only a stray word with the query, which is noise, not a match.
const MIN_SCORE = 3;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token));
}

function signatureScore(signature: string[], query: Set<string>): number {
  if (signature.length === 0) return 0;
  const matched = signature.filter((token) => query.has(token)).length;
  if (matched === signature.length) return 2 * matched + 2;
  // A partial match needs two shared words, or every query with "error" would hit something.
  return matched >= 2 ? matched : 0;
}

function scoreRunbook(runbook: Runbook, query: string): number {
  const words = new Set(tokens(query));
  const signatures = runbook.signatures.reduce(
    (sum, signature) => sum + signatureScore(tokens(signature), words),
    0,
  );
  const title = tokens(runbook.title).filter((token) => words.has(token)).length;
  const relevance = signatures + title;
  if (relevance < MIN_SCORE) return 0;
  const service = tokens(runbook.service);
  const serviceNamed = service.length > 0 && service.every((token) => words.has(token));
  return relevance + (serviceNamed ? 2 : 0);
}

/** Runbooks that genuinely match the query, best first. */
export function rankRunbooks(runbooks: Runbook[], query: string): Runbook[] {
  return runbooks
    .map((runbook) => ({ runbook, score: scoreRunbook(runbook, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.runbook.title.localeCompare(b.runbook.title))
    .map(({ runbook }) => runbook);
}

const CACHE_MS = 60_000;

export class NotionRunbooks implements Runbooks {
  private cache: { at: number; runbooks: Promise<Runbook[]> } | undefined;

  constructor(
    private readonly options: {
      client: NotionClient;
      databases: () => Promise<Databases>;
    },
  ) {}

  async search(query: string): Promise<RunbookMatch[]> {
    const runbooks = await this.load();
    return rankRunbooks(runbooks, query).map(({ title, notionPageId, steps, about }) => ({
      title,
      notionPageId,
      steps,
      ...(about ? { about } : {}),
    }));
  }

  private load(): Promise<Runbook[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < CACHE_MS) return this.cache.runbooks;
    const runbooks = this.fetchAll();
    const entry = { at: now, runbooks };
    this.cache = entry;
    runbooks.catch(() => {
      if (this.cache === entry) this.cache = undefined;
    });
    return runbooks;
  }

  private async fetchAll(): Promise<Runbook[]> {
    const { client } = this.options;
    const { runbooks } = await this.options.databases();
    const pages = await client.queryDataSource(runbooks.dataSourceId);
    return Promise.all(
      pages.map(async (page) => {
        const blocks = await client.listChildren(page.id);
        const about = aboutOf(blocks);
        return {
          ...runbookProperties(page),
          notionPageId: page.id,
          steps: blocks
            .flatMap((block) => (block.numbered_list_item ? [block.numbered_list_item] : []))
            .map((item) => plainText(item.rich_text))
            .filter((step) => step.length > 0),
          ...(about ? { about } : {}),
        };
      }),
    );
  }
}

const ABOUT_MAX_CHARS = 1000;

/** The paragraph under a page's "About the service" heading. */
function aboutOf(blocks: BlockResponse[]): string | undefined {
  const heading = blocks.findIndex(
    (block) => block.heading_3 && plainText(block.heading_3.rich_text).trim() === ABOUT_HEADING,
  );
  const paragraph = heading === -1 ? undefined : blocks[heading + 1]?.paragraph;
  return paragraph && plainText(paragraph.rich_text).trim().slice(0, ABOUT_MAX_CHARS);
}

function runbookProperties(page: PageResponse): Omit<Runbook, "notionPageId" | "steps"> {
  const property = (name: string) => page.properties[name];
  return {
    title: plainText(property(RUNBOOK.title)?.title ?? []),
    service: property(RUNBOOK.service)?.select?.name ?? "",
    signatures: (property(RUNBOOK.signatures)?.multi_select ?? []).map((option) => option.name),
  };
}
