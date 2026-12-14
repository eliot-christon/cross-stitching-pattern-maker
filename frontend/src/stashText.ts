/**
 * The one plain-text form of a stash, to back it up and to fill it in bulk: entries apart
 * on new lines, commas or semicolons, each a DMC code alone (one skein) or a code and its
 * skeins (`310`, `310 2`, `310 x2`, `310 x 2`). Forgiving on spacing and case, never
 * silent: every entry it cannot read is reported with its text and line.
 */

export interface StashEntry {
  /** The DMC code, as the table spells it. */
  readonly code: string;
  readonly skeins: number;
}

/** The skeins one stash thread may hold, from `/limits` `stash.skeins`. */
export interface SkeinBounds {
  readonly min: number;
  readonly max: number;
}

/** An entry that could not be read: its text, its line (from 1) and why. */
export interface TextReport {
  readonly text: string;
  readonly line: number;
  readonly message: string;
}

export interface ParsedStash {
  /** The threads read, in the order they first appear, a code given twice added up. */
  readonly threads: readonly StashEntry[];
  readonly reports: readonly TextReport[];
  /** What was read but changed, such as a sum capped at the maximum. */
  readonly notes: readonly string[];
}

const COUNT = /^\d+$/;

/** What is wrong with skeins outside `bounds`, said one way wherever they are typed. */
export function skeinsMessage(bounds: SkeinBounds): string {
  return `The skeins must be a whole number from ${bounds.min} to ${bounds.max}.`;
}

/** The threads of `text`, against the DMC codes `knownCodes` and the skeins `bounds`. */
export function parseStashText(
  text: string,
  knownCodes: readonly string[],
  bounds: SkeinBounds,
): ParsedStash {
  const spelling = new Map(knownCodes.map((code) => [code.toLowerCase(), code]));
  const skeins = new Map<string, number>();
  const reports: TextReport[] = [];
  const capped = new Set<string>();
  text.split(/\r\n|\r|\n/).forEach((lineText, index) => {
    for (const entry of lineText.split(/[,;]/)) {
      const trimmed = entry.trim();
      if (trimmed === "") continue;
      const read = readEntry(trimmed, spelling, bounds);
      if (typeof read === "string") {
        reports.push({ text: trimmed, line: index + 1, message: read });
        continue;
      }
      const total = (skeins.get(read.code) ?? 0) + read.skeins;
      if (total > bounds.max) capped.add(read.code);
      skeins.set(read.code, Math.min(total, bounds.max));
    }
  });
  return {
    threads: [...skeins].map(([code, count]) => ({ code, skeins: count })),
    reports,
    notes: [...capped].map((code) => `${code}: added up to more than ${bounds.max} skeins, kept at ${bounds.max}`),
  };
}

/** One entry's thread, or why it cannot be read. */
function readEntry(entry: string, spelling: ReadonlyMap<string, string>, bounds: SkeinBounds): StashEntry | string {
  const [typed = "", ...rest] = entry.split(/\s+/);
  const code = spelling.get(typed.toLowerCase());
  if (code === undefined) return `"${typed}" is not a DMC code`;
  const count = countOf(rest);
  if (count === undefined) return `write a code, then its skeins, such as "${code} 2"`;
  const value = Number(count);
  if (!COUNT.test(count) || value < bounds.min || value > bounds.max) return skeinsMessage(bounds);
  return { code, skeins: value };
}

/** The skeins typed after a code: "1" for none, `undefined` when the words do not read as
 * a count (`2`, `x2` or `x 2`). */
function countOf(words: readonly string[]): string | undefined {
  const [first, second, ...more] = words;
  if (first === undefined) return "1";
  if (second === undefined) return first.replace(/^x/i, "") || undefined;
  if (more.length === 0 && first.toLowerCase() === "x") return second;
  return undefined;
}

/** One `code skeins` line per thread, in order, with no trailing newline: what
 * `parseStashText` reads back to the same threads. */
export function formatStashText(threads: readonly StashEntry[]): string {
  return threads.map((thread) => `${thread.code} ${thread.skeins}`).join("\n");
}
