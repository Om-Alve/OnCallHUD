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
const LENS_REPLACEMENTS: [RegExp, string][] = [
  [/[✓✔]/gu, "√"],
  [/[✗❌]/gu, "×"],
  [/->/g, "→"],
];

/** Maps text from people and agents to glyphs the lens draws: ✓ to √, ✗ to ×, -> to →; drops the rest. */
export function toLensGlyphs(text: string): string {
  let out = text;
  for (const [pattern, replacement] of LENS_REPLACEMENTS) out = out.replace(pattern, replacement);
  let kept = "";
  for (const ch of out) {
    if (ch === "\n" || (ch >= " " && ch <= "~") || LENS_SYMBOLS.includes(ch)) kept += ch;
  }
  return kept
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n");
}
