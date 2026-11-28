import { fitToBytes, type PullRequestDetail } from "@oncall-hud/protocol";
import { FULL_WIDTH } from "./screens/geometry";
import { charWidth, fitWidth, textWidth } from "./text";

export const PR_GUTTER_PX = 24;
const CODE_PX = FULL_WIDTH - PR_GUTTER_PX - 12;
// Six rows in each of the four containers stay within the 999-byte limit at 160 bytes a row.
const ROW_MAX_BYTES = 160;
/** Rows one changed line may take; the last is cut if the line needs more. */
const MAX_ROWS_PER_LINE = 3;
const CONTINUATION_INDENT = "    ";
const BREAK_AFTER = /[\s,;(){}[\]&|=:?]/;

export type PrTier = "bright" | "context" | "removed";

/** One row of the PR screen. A changed line too wide for the lens continues on rows without a marker. */
export interface PrRow {
  tier: PrTier;
  marker: string;
  text: string;
}

const fit = (value: string) => fitToBytes(fitWidth(value, CODE_PX), ROW_MAX_BYTES);

/** How many characters of `code` fit `maxWidth` px, ending after a space or punctuation if the second half has one. */
function breakAt(code: string, maxWidth: number): number {
  let width = 0;
  let fits = 0;
  let lastBreak = 0;
  for (const ch of code) {
    width += charWidth(ch);
    if (width > maxWidth) break;
    fits += ch.length;
    if (BREAK_AFTER.test(ch)) lastBreak = fits;
  }
  return Math.max(1, lastBreak >= fits / 2 ? lastBreak : fits);
}

function wrapCode(code: string, indent: string): string[] {
  const rows: string[] = [];
  let lead = indent;
  let rest = code;
  while (rows.length < MAX_ROWS_PER_LINE - 1 && textWidth(`${lead}${rest}`) > CODE_PX) {
    const cut = breakAt(rest, CODE_PX - textWidth(lead));
    rows.push(fitToBytes(`${lead}${rest.slice(0, cut).trimEnd()}`, ROW_MAX_BYTES));
    rest = rest.slice(cut).trimStart();
    lead = `${indent}${CONTINUATION_INDENT}`;
  }
  return [...rows, fit(`${lead}${rest}`)];
}

const HUNK_START = /^@@ (line \d+)$/;

/**
 * One diff line as rows: a file heading, a hunk start, or code with half its indentation. A file
 * heading takes the start of the hunk that follows it, `next`, onto its own row.
 */
function rowsOf(line: string, next: string | undefined): PrRow[] {
  if (line.startsWith("@@")) return [{ tier: "context", marker: "", text: fit(line) }];
  // A blank context line arrives as "" once the lens mapping has trimmed its trailing space.
  if (line === "") return [{ tier: "context", marker: "", text: "" }];
  const marker = line[0];
  if (marker !== "+" && marker !== "-" && marker !== " ") {
    const hunk = HUNK_START.exec(next ?? "")?.[1];
    return [{ tier: "bright", marker: "■", text: fit(hunk ? `${line} · ${hunk}` : line) }];
  }
  const code = line.slice(1);
  const indent = " ".repeat(Math.min(8, Math.ceil((code.length - code.trimStart().length) / 2)));
  if (marker === " ") {
    return [{ tier: "context", marker: "", text: fit(`${indent}${code.trimStart()}`) }];
  }
  // A changed line is wrapped, not cut: its end is often the change.
  const tier = marker === "+" ? "bright" : "removed";
  return wrapCode(code.trimStart(), indent).map((text, index) => ({
    tier,
    marker: index === 0 ? marker : "",
    text,
  }));
}

/** The rows of the PR screen, with one "… N more lines" row when the server left lines out. */
export function prRows(detail: PullRequestDetail): PrRow[] {
  const { lines } = detail;
  const isHeading = (line: string | undefined) => line !== undefined && /^[^@+\- ]/.test(line);
  const rows = lines.flatMap((line, index) =>
    // The first hunk's start is on its file's heading row.
    HUNK_START.test(line) && isHeading(lines[index - 1]) ? [] : rowsOf(line, lines[index + 1]),
  );
  if (detail.omittedLines > 0) {
    rows.push({
      tier: "context",
      marker: "",
      text: `… ${detail.omittedLines} more lines on GitHub`,
    });
  }
  return rows;
}
