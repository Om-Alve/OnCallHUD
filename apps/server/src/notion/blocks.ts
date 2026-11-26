// Request shapes for the few Notion blocks and rich-text runs this adapter writes.

export type RichText =
  | {
      type: "text";
      text: { content: string; link?: { url: string } };
      annotations?: { bold?: boolean; code?: boolean; italic?: boolean };
    }
  | { type: "mention"; mention: { date: { start: string } } }
  | { type: "mention"; mention: { page: { id: string } } };

type TextBlockType =
  | "paragraph"
  | "heading_2"
  | "heading_3"
  | "bulleted_list_item"
  | "numbered_list_item"
  | "quote";

export type Block =
  | { type: TextBlockType; [key: string]: unknown }
  | { type: "to_do"; to_do: { rich_text: RichText[]; checked: boolean } }
  | {
      type: "callout";
      callout: { rich_text: RichText[]; icon: { type: "emoji"; emoji: string }; color: string };
    }
  | { type: "divider"; divider: Record<string, never> };

export type Inline = string | RichText;

const MAX_TEXT = 2000;

export function text(content: string): RichText {
  return { type: "text", text: { content: content.slice(0, MAX_TEXT) } };
}

export function bold(content: string): RichText {
  return {
    type: "text",
    text: { content: content.slice(0, MAX_TEXT) },
    annotations: { bold: true },
  };
}

export function code(content: string): RichText {
  return {
    type: "text",
    text: { content: content.slice(0, MAX_TEXT) },
    annotations: { code: true },
  };
}

export function link(content: string, url: string): RichText {
  return { type: "text", text: { content, link: { url } } };
}

export function dateMention(ms: number): RichText {
  return { type: "mention", mention: { date: { start: new Date(ms).toISOString() } } };
}

export function pageMention(pageId: string): RichText {
  return { type: "mention", mention: { page: { id: pageId } } };
}

export function rich(parts: Inline[]): RichText[] {
  return parts.map((part) => (typeof part === "string" ? text(part) : part));
}

function textBlock(type: TextBlockType, parts: Inline[]): Block {
  return { type, [type]: { rich_text: rich(parts) } };
}

export const paragraph = (...parts: Inline[]): Block => textBlock("paragraph", parts);
export const heading2 = (...parts: Inline[]): Block => textBlock("heading_2", parts);
export const heading3 = (...parts: Inline[]): Block => textBlock("heading_3", parts);
export const bullet = (...parts: Inline[]): Block => textBlock("bulleted_list_item", parts);
export const numbered = (...parts: Inline[]): Block => textBlock("numbered_list_item", parts);
export const quote = (...parts: Inline[]): Block => textBlock("quote", parts);

export function todo(checked: boolean, ...parts: Inline[]): Block {
  return { type: "to_do", to_do: { rich_text: rich(parts), checked } };
}

export function callout(emoji: string, color: string, ...parts: Inline[]): Block {
  return {
    type: "callout",
    callout: { rich_text: rich(parts), icon: { type: "emoji", emoji }, color },
  };
}

export function divider(): Block {
  return { type: "divider", divider: {} };
}

function plainInline(part: RichText): string {
  if (part.type === "text") {
    return part.text.link ? `[${part.text.content}](${part.text.link.url})` : part.text.content;
  }
  return "date" in part.mention
    ? `@date(${part.mention.date.start})`
    : `@page(${part.mention.page.id})`;
}

/** One line per block, such as "heading_2: Timeline" or "[x] step", for logs and tests. */
export function plainText(block: Block): string {
  const body = (block as Record<string, unknown>)[block.type] as {
    rich_text?: RichText[];
    checked?: boolean;
  };
  const text = (body.rich_text ?? []).map(plainInline).join("");
  if (block.type === "to_do") return `${body.checked ? "[x]" : "[ ]"} ${text}`;
  return `${block.type}: ${text}`;
}
