export const ROOT_CAUSE_MAX_CHARS = 38;
export const FIX_MAX_CHARS = 42;
export const TEXT_CONTAINER_MAX_BYTES = 999;
export const LIST_ITEM_MAX_BYTES = 63;
export const LIST_MAX_ITEMS = 20;
export const GLASS_WIDTH = 576;
export const GLASS_HEIGHT = 288;
export const SPARKLINE_WIDTH = 288;
export const SPARKLINE_HEIGHT = 144;

const ELLIPSIS = "…";

// Counts UTF-16 code units, the same unit zod's string .max() uses, so fitted text always passes the schema.
export function fitToGlass(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 0) return "";
  let end = maxChars - ELLIPSIS.length;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + ELLIPSIS;
}

// Glyphs measured to render on the lens (docs/even-hub-notes.md, "Glyphs"); everything else is blank.
const LENS_SYMBOLS = "·•●○√×▲▼▶↑→←»›…—–°±≥─│┌┐└┘├┼━▁▄█■□◆";
const ARROW: [RegExp, string] = [/->/g, "→"];

const MARK_REPLACEMENTS: [RegExp, string][] = [
  [/[✓✔]/gu, "√"],
  [/[✗❌]/gu, "×"],
];

function drawable(ch: string): boolean {
  return ch === "\n" || (ch >= " " && ch <= "~") || LENS_SYMBOLS.includes(ch);
}

/** Maps text from people and agents to glyphs the lens draws: ✓ to √, ✗ to ×, -> to →; drops the rest. */
export function toLensGlyphs(text: string): string {
  let out = text;
  for (const [pattern, replacement] of [...MARK_REPLACEMENTS, ARROW]) {
    out = out.replace(pattern, replacement);
  }
  let kept = "";
  for (const ch of out) if (drawable(ch)) kept += ch;
  return kept
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n");
}

/**
 * The same mapping for one line of code from a diff. Indentation and the leading diff marker are
 * meaningful there, so spaces are kept, a tab becomes two spaces and "->" stays as written; a
 * glyph the lens cannot draw becomes "?" so the line never silently reads as different code.
 */
export function toLensCode(line: string): string {
  let out = line.replace(/[\r\n]/g, "").replace(/\t/g, "  ");
  for (const [pattern, replacement] of MARK_REPLACEMENTS) out = out.replace(pattern, replacement);
  let kept = "";
  for (const ch of out) kept += drawable(ch) ? ch : "?";
  return kept.trimEnd();
}

/** The number of bytes `text` takes as UTF-8. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Cuts `text` to at most `maxBytes` bytes of UTF-8, ending in "…" when it had to cut. */
export function fitToBytes(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  const budget = maxBytes - utf8Length(ELLIPSIS);
  let used = 0;
  let out = "";
  for (const ch of text) {
    used += utf8Length(ch);
    if (used > budget) break;
    out += ch;
  }
  return out + ELLIPSIS;
}
