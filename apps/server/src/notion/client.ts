import { z } from "zod";

// 2026-03-11 is the newest Notion-Version: databases are containers of data sources,
// rows live in a data source, and trash is reported as `in_trash`.
export const NOTION_VERSION = "2026-03-11";
const BASE_URL = "https://api.notion.com/v1";
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface NotionClientOptions {
  token: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

const RichTextSchema = z.array(z.object({ plain_text: z.string() }));
export type RichTextResponse = z.infer<typeof RichTextSchema>;

export function plainText(richText: RichTextResponse): string {
  return richText.map((part) => part.plain_text).join("");
}

const ErrorSchema = z.object({ code: z.string(), message: z.string() });

const BlockSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  paragraph: z.object({ rich_text: RichTextSchema }).optional(),
  numbered_list_item: z.object({ rich_text: RichTextSchema }).optional(),
  child_database: z.object({ title: z.string() }).optional(),
});
export type BlockResponse = z.infer<typeof BlockSchema>;

const BlockListSchema = z.object({
  results: z.array(BlockSchema),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
});

const PropertyValueSchema = z.looseObject({
  type: z.string(),
  title: RichTextSchema.optional(),
  rich_text: RichTextSchema.optional(),
  select: z.object({ name: z.string() }).nullable().optional(),
  status: z.object({ name: z.string() }).nullable().optional(),
  multi_select: z.array(z.object({ name: z.string() })).optional(),
  url: z.string().nullable().optional(),
  date: z.object({ start: z.string() }).nullable().optional(),
});

const PageSchema = z.object({
  id: z.string(),
  url: z.string(),
  in_trash: z.boolean().optional(),
  properties: z.record(z.string(), PropertyValueSchema),
});
export type PageResponse = z.infer<typeof PageSchema>;
export type PropertyValue = z.infer<typeof PropertyValueSchema>;

const PageListSchema = z.object({
  results: z.array(PageSchema),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
});

const DatabaseSchema = z.object({
  id: z.string(),
  url: z.string(),
  data_sources: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type DatabaseResponse = z.infer<typeof DatabaseSchema>;

const DataSourceSchema = z.object({
  id: z.string(),
  properties: z.record(z.string(), z.object({ type: z.string() })),
});
export type DataSourceResponse = z.infer<typeof DataSourceSchema>;

export class NotionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`Notion ${status} ${code}: ${message}`);
  }
}

type Json = Record<string, unknown>;

export class NotionClient {
  private readonly fetch: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: NotionClientOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async listChildren(blockId: string): Promise<BlockResponse[]> {
    const blocks: BlockResponse[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&start_cursor=${cursor}` : "";
      const page = BlockListSchema.parse(
        await this.request("GET", `/blocks/${blockId}/children?page_size=100${query}`),
      );
      blocks.push(...page.results);
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
    return blocks;
  }

  async appendChildren(blockId: string, children: Json[], position?: Json): Promise<void> {
    // Notion takes at most 100 children per request.
    for (let start = 0; start < children.length; start += 100) {
      const batch = children.slice(start, start + 100);
      const body: Json = { children: batch };
      if (position && start === 0) body.position = position;
      await this.request("PATCH", `/blocks/${blockId}/children`, body);
    }
  }

  async updateBlock(blockId: string, body: Json): Promise<void> {
    await this.request("PATCH", `/blocks/${blockId}`, body);
  }

  async deleteBlock(blockId: string): Promise<void> {
    await this.request("DELETE", `/blocks/${blockId}`);
  }

  async retrieveDatabase(databaseId: string): Promise<DatabaseResponse> {
    return DatabaseSchema.parse(await this.request("GET", `/databases/${databaseId}`));
  }

  async createDatabase(body: Json): Promise<DatabaseResponse> {
    return DatabaseSchema.parse(await this.request("POST", "/databases", body));
  }

  async retrieveDataSource(dataSourceId: string): Promise<DataSourceResponse> {
    return DataSourceSchema.parse(await this.request("GET", `/data_sources/${dataSourceId}`));
  }

  async updateDataSource(dataSourceId: string, body: Json): Promise<void> {
    await this.request("PATCH", `/data_sources/${dataSourceId}`, body);
  }

  async queryDataSource(dataSourceId: string, body: Json = {}): Promise<PageResponse[]> {
    const pages: PageResponse[] = [];
    let cursor: string | null = null;
    do {
      const request: Json = { ...body, page_size: 100 };
      if (cursor) request.start_cursor = cursor;
      const page = PageListSchema.parse(
        await this.request("POST", `/data_sources/${dataSourceId}/query`, request),
      );
      pages.push(...page.results);
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
    return pages;
  }

  async retrievePage(pageId: string): Promise<PageResponse> {
    return PageSchema.parse(await this.request("GET", `/pages/${pageId}`));
  }

  async createPage(body: Json): Promise<PageResponse> {
    return PageSchema.parse(await this.request("POST", "/pages", body));
  }

  async updatePage(pageId: string, body: Json): Promise<PageResponse> {
    return PageSchema.parse(await this.request("PATCH", `/pages/${pageId}`, body));
  }

  private async request(method: string, path: string, body?: Json): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      const response = await this.fetch(`${BASE_URL}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          "Notion-Version": NOTION_VERSION,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.ok) return response.json();
      if (RETRYABLE.has(response.status) && attempt < MAX_ATTEMPTS) {
        const retryAfter = Number(response.headers.get("retry-after"));
        await this.sleep(retryAfter > 0 ? retryAfter * 1000 : 400 * attempt);
        continue;
      }
      const text = await response.text();
      const parsed = ErrorSchema.safeParse(safeJson(text));
      throw parsed.success
        ? new NotionError(response.status, parsed.data.code, parsed.data.message)
        : new NotionError(response.status, "unknown", text.slice(0, 200));
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
