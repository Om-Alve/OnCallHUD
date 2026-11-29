// The lens font as the simulator's LVGL draws it: a Latin face, then a symbol face and a CJK face
// as fallbacks, 4 bits a pixel, with class kerning in the first two (see README.md here).
import { BASE_LINE, GLYPHS, KERNING, LINE_HEIGHT } from "./font-data";

export { BASE_LINE, LINE_HEIGHT };

export interface Glyph {
  /** 0 Latin, 1 symbols, 2 CJK: the face of the fallback chain that holds it. */
  font: number;
  /** Advance in 1/16 px, before kerning. */
  advance: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  /** One level 0-15 a pixel, row by row. */
  pixels: Uint8Array;
}

/** A glyph no face has. The simulator leaves a gap as wide as LVGL's placeholder box. */
const MISSING_ADVANCE = (Math.floor(LINE_HEIGHT / 2) + 2) * 16;

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const glyphCache = new Map<string, Glyph | null>();

export function glyphOf(ch: string): Glyph | null {
  const cached = glyphCache.get(ch);
  if (cached !== undefined) return cached;
  const record = GLYPHS[ch];
  let glyph: Glyph | null = null;
  if (record !== undefined) {
    const [font, advance, width, height, offsetX, offsetY, bits] = record;
    const packed = decodeBase64(bits);
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) {
      const byte = packed[i >> 1] ?? 0;
      pixels[i] = i % 2 === 0 ? byte >> 4 : byte & 15;
    }
    glyph = { font, advance, width, height, offsetX, offsetY, pixels };
  }
  glyphCache.set(ch, glyph);
  return glyph;
}

const kernValues = KERNING.map((table) => {
  const raw = decodeBase64(table.values);
  return Int8Array.from(raw, (b) => (b > 127 ? b - 256 : b));
});

/** The kerning between `ch` and `next` in face `font`, in 1/16 px. LVGL looks the next character
 * up in the face that draws `ch`, even when another face will draw it. */
function kerning(font: number, ch: string, next: string | undefined): number {
  if (next === undefined) return 0;
  const table = KERNING[font];
  const values = kernValues[font];
  if (table === undefined || values === undefined) return 0;
  const left = table.classes[ch]?.[0] ?? 0;
  const right = table.classes[next]?.[1] ?? 0;
  if (left === 0 || right === 0) return 0;
  return values[(left - 1) * table.right + (right - 1)] ?? 0;
}

/** How far the pen moves after `ch` when `next` follows, in whole pixels, as LVGL rounds it. */
export function advanceOf(ch: string, next: string | undefined): number {
  const glyph = glyphOf(ch);
  if (glyph === null) return MISSING_ADVANCE >> 4;
  return (glyph.advance + kerning(glyph.font, ch, next) + 8) >> 4;
}

export interface PlacedGlyph {
  ch: string;
  /** Pen position from the start of the line. */
  x: number;
  glyph: Glyph | null;
}

/** Every character of one line with the pen position LVGL draws it at. */
export function layoutLine(line: string): { glyphs: PlacedGlyph[]; width: number } {
  const chars = Array.from(line);
  const glyphs: PlacedGlyph[] = [];
  let x = 0;
  chars.forEach((ch, i) => {
    glyphs.push({ ch, x, glyph: glyphOf(ch) });
    x += advanceOf(ch, chars[i + 1]);
  });
  return { glyphs, width: x };
}

export function lineWidth(line: string): number {
  return layoutLine(line).width;
}

// LVGL's LV_TXT_BREAK_CHARS: a line may end after any of these.
const BREAK_AFTER = new Set([" ", ",", ".", ";", ":", "-", "_", ")", "]", "}"]);

/**
 * Splits `content` into the lines the lens shows in a container `maxWidth` px wide: at each "\n",
 * and where a line would overflow, after the last space or break character that fits (or inside
 * a word too long for a line of its own). The plugin breaks its own lines, so this rarely acts.
 */
export function wrapLines(content: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const paragraph of content.split("\n")) {
    let rest = Array.from(paragraph);
    if (rest.length === 0) out.push("");
    while (rest.length > 0) {
      let x = 0;
      let fit = 0;
      let lastBreak = -1;
      while (fit < rest.length) {
        const ch = rest[fit] as string;
        const w = advanceOf(ch, rest[fit + 1]);
        // A space may hang past the edge, as LVGL lets it.
        if (x + w > maxWidth && ch !== " ") break;
        x += w;
        if (BREAK_AFTER.has(ch)) lastBreak = fit;
        fit++;
      }
      if (fit === rest.length) {
        out.push(rest.join(""));
        break;
      }
      const cut = lastBreak >= 0 ? lastBreak + 1 : Math.max(1, fit);
      out.push(rest.slice(0, cut).join(""));
      rest = rest.slice(cut);
    }
  }
  return out;
}
