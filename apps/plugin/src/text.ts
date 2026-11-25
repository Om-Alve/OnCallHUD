// Advance widths in pixels, measured on simulator 0.9.5 (docs/even-hub-notes.md, "Glyph widths").
// Rounded up, so text measured here never wraps earlier on the lens than this module predicts.
const NARROW = 5.2;
const WIDTHS: Record<string, number> = {
  " ": 5.2,
  i: NARROW,
  j: NARROW,
  l: 4.2,
  ".": NARROW,
  ",": NARROW,
  ":": 4.2,
  ";": NARROW,
  "'": 4.2,
  "|": 4.2,
  "!": 4.2,
  "·": NARROW,
  I: NARROW,
  "/": NARROW,
  f: 7.4,
  r: 7.4,
  t: 6.4,
  "(": 6.4,
  ")": 6.4,
  "[": 7.4,
  "]": 7.4,
  '"': 6.4,
  "1": 7.4,
  "*": 8.4,
  J: 8.4,
  k: 9.4,
  z: 9.4,
  L: 9.4,
  _: 9.4,
  "√": 9.6,
  c: 10.4,
  e: 10.4,
  o: 10.4,
  s: 10.4,
  E: 10.4,
  F: 10.4,
  T: 10.5,
  "-": 10.4,
  ">": 10.4,
  "<": 10.4,
  "+": 10.4,
  "=": 10.4,
  "×": 10.4,
  "…": 10.4,
  m: 16.6,
  w: 15.6,
  M: 16.6,
  W: 16.6,
  "~": 16.6,
  "#": 14.6,
  "%": 14.6,
  "&": 15.6,
  "@": 17.6,
  "→": 17.6,
};
const LOWER_DEFAULT = 11.5;
const UPPER_DEFAULT = 12.5;
const WIDE = 13.6;
// Geometric symbols (▶ ● ○ ■ □ ▲ █ ▁ ━ ─) all measured about 20.5 px.
const SYMBOL = 20.8;

export function charWidth(ch: string): number {
  const known = WIDTHS[ch];
  if (known !== undefined) return known;
  if (/[a-z]/.test(ch)) return LOWER_DEFAULT;
  if (/[AVXY]/.test(ch)) return WIDE;
  if (/[A-Z0-9?]/.test(ch)) return UPPER_DEFAULT;
  if (ch.charCodeAt(0) >= 0x2500) return SYMBOL;
  return UPPER_DEFAULT;
}

export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

const ELLIPSIS = "…";

/** Cuts `text` so it fits `maxWidth` pixels on one line, ending in "…" when it had to cut. */
export function fitWidth(text: string, maxWidth: number): string {
  if (textWidth(text) <= maxWidth) return text;
  const budget = maxWidth - charWidth(ELLIPSIS);
  let width = 0;
  let out = "";
  for (const ch of text) {
    width += charWidth(ch);
    if (width > budget) break;
    out += ch;
  }
  return `${out.trimEnd()}${ELLIPSIS}`;
}

/**
 * Breaks `text` into at most `maxLines` lines of at most `maxWidth` pixels, breaking only at spaces.
 * It prefers a break at a phrase boundary, otherwise the break that makes the longest line
 * shortest, and never leaves a line as a stray fragment such as "3)". Text that needs more lines
 * than allowed loses its tail to "…" on the last line.
 */
export function wrapBalanced(text: string, maxWidth: number, maxLines: number): string[] {
  const words = joinMarks(
    text
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0),
  );
  if (words.length === 0) return [""];
  if (maxLines <= 1 || textWidth(words.join(" ")) <= maxWidth) {
    return [fitWidth(words.join(" "), maxWidth)];
  }
  const best = bestSplit(words, maxWidth, maxLines);
  if (best !== null) return best;
  // No balanced split fits: fill greedily and cut the last line.
  const lines: string[] = [];
  let rest = words;
  while (lines.length < maxLines - 1 && rest.length > 0) {
    let take = 1;
    while (take < rest.length && textWidth(rest.slice(0, take + 1).join(" ")) <= maxWidth) take++;
    lines.push(fitWidth(rest.slice(0, take).join(" "), maxWidth));
    rest = rest.slice(take);
  }
  if (rest.length > 0) lines.push(fitWidth(rest.join(" "), maxWidth));
  return lines;
}

// An arrow or separator stays at the end of the line before it, never starting a line.
function joinMarks(words: string[]): string[] {
  const out: string[] = [];
  for (const word of words) {
    const previous = out.at(-1);
    if (previous !== undefined && /^[→·—–-]$/.test(word))
      out[out.length - 1] = `${previous} ${word}`;
    else out.push(word);
  }
  return out;
}

interface Candidate {
  lines: string[];
  /** Width of the longest line. */
  worst: number;
  /** Every line but the last ends at a phrase boundary: an arrow, separator, comma or colon. */
  phrased: boolean;
  /** The shortest line is at least 40 % of the longest, so no line is a stray fragment. */
  even: boolean;
}

const PHRASE_END = /[→·—–,:;]$/;

// Fewest lines first; among those, a break at a phrase boundary ("Guard empty cart →" / "return
// 400") beats a purely balanced one, as long as it leaves no stray fragment.
function better(a: Candidate, b: Candidate): boolean {
  if (a.lines.length !== b.lines.length) return a.lines.length < b.lines.length;
  const aGood = a.phrased && a.even;
  const bGood = b.phrased && b.even;
  if (aGood !== bGood) return aGood;
  return a.worst < b.worst;
}

function bestSplit(words: string[], maxWidth: number, maxLines: number): string[] | null {
  let best: Candidate | null = null;
  const search = (start: number, linesLeft: number, acc: string[]) => {
    if (start === words.length) {
      const widths = acc.map(textWidth);
      const worst = Math.max(...widths);
      const candidate: Candidate = {
        lines: [...acc],
        worst,
        phrased: acc.slice(0, -1).every((line) => PHRASE_END.test(line)),
        even: Math.min(...widths) >= 0.4 * worst,
      };
      if (best === null || better(candidate, best)) best = candidate;
      return;
    }
    if (linesLeft === 0) return;
    for (let end = start + 1; end <= words.length; end++) {
      const line = words.slice(start, end).join(" ");
      if (textWidth(line) > maxWidth) break;
      acc.push(line);
      search(end, linesLeft - 1, acc);
      acc.pop();
    }
  };
  search(0, maxLines, []);
  return (best as Candidate | null)?.lines ?? null;
}

/** "->" from agent text becomes the arrow glyph the lens renders. */
export function glassText(text: string): string {
  return text.replace(/\s*->\s*/g, " → ");
}
