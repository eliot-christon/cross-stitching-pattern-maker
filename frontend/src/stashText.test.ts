import { describe, expect, it } from "vitest";

import { formatStashText, parseStashText } from "./stashText";

const CODES = ["310", "321", "666", "Blanc", "B5200", "797"];
const BOUNDS = { min: 1, max: 99 };

function parse(text: string) {
  return parseStashText(text, CODES, BOUNDS);
}

describe("parsing stash text", () => {
  it("reads one entry per line, a bare code being one skein", () => {
    const parsed = parse("310 2\n321\n");
    expect(parsed.threads).toEqual([
      { code: "310", skeins: 2 },
      { code: "321", skeins: 1 },
    ]);
    expect(parsed.reports).toEqual([]);
  });

  it("separates entries by commas and semicolons", () => {
    const parsed = parse("310, 321; 666");
    expect(parsed.threads).toEqual([
      { code: "310", skeins: 1 },
      { code: "321", skeins: 1 },
      { code: "666", skeins: 1 },
    ]);
    expect(parsed.reports).toEqual([]);
  });

  it.each(["  310   2 ", "310 x2", "310 x 2", "310 X2"])("reads %j as 310 x 2", (text) => {
    const parsed = parse(text);
    expect(parsed.threads).toEqual([{ code: "310", skeins: 2 }]);
    expect(parsed.reports).toEqual([]);
  });

  it("writes codes as the table spells them, whatever the case typed", () => {
    expect(parse("blanc 3").threads).toEqual([{ code: "Blanc", skeins: 3 }]);
    expect(parse("b5200").threads).toEqual([{ code: "B5200", skeins: 1 }]);
    expect(parse("BLANC").threads).toEqual([{ code: "Blanc", skeins: 1 }]);
  });

  it("keeps the first-appearance order", () => {
    const codes = parse("666\n310\n321").threads.map((thread) => thread.code);
    expect(codes).toEqual(["666", "310", "321"]);
  });

  it("reports an unknown code with its text and 1-based line, and keeps the others", () => {
    const parsed = parse("310\n9999\n321");
    expect(parsed.threads).toEqual([
      { code: "310", skeins: 1 },
      { code: "321", skeins: 1 },
    ]);
    expect(parsed.reports).toHaveLength(1);
    expect(parsed.reports[0]?.text).toContain("9999");
    expect(parsed.reports[0]?.line).toBe(2);
    expect(parsed.reports[0]?.message.length).toBeGreaterThan(0);
  });

  it("counts lines from the text, blank ones included", () => {
    const parsed = parse("310\n\n\n9999");
    expect(parsed.reports.map((report) => report.line)).toEqual([4]);
  });

  it("reports the line of an entry after a comma on the same line", () => {
    const parsed = parse("310, 9999; 321");
    expect(parsed.reports).toHaveLength(1);
    expect(parsed.reports[0]?.line).toBe(1);
    expect(parsed.reports[0]?.text).toContain("9999");
    expect(parsed.threads.map((thread) => thread.code)).toEqual(["310", "321"]);
  });

  it.each(["310 0", "310 100", "310 two", "310 2.5", "310 2 3", "310 321", "310 -1"])(
    "reports %j and adds nothing for it",
    (text) => {
      const parsed = parse(text);
      expect(parsed.threads).toEqual([]);
      expect(parsed.reports).toHaveLength(1);
      expect(parsed.reports[0]?.line).toBe(1);
      expect(parsed.reports[0]?.text).toContain("310");
    },
  );

  it("accepts the bounds themselves", () => {
    expect(parse("310 1").reports).toEqual([]);
    expect(parse("310 99").threads).toEqual([{ code: "310", skeins: 99 }]);
  });

  it("uses the bounds it is given", () => {
    const parsed = parseStashText("310 5\n321 4", CODES, { min: 1, max: 4 });
    expect(parsed.threads).toEqual([{ code: "321", skeins: 4 }]);
    expect(parsed.reports).toHaveLength(1);
    expect(parsed.reports[0]?.line).toBe(1);
  });

  it("does not keep a thread whose later duplicate is unreadable", () => {
    const parsed = parse("310 2\n310 x");
    expect(parsed.threads).toEqual([{ code: "310", skeins: 2 }]);
    expect(parsed.reports).toHaveLength(1);
    expect(parsed.reports[0]?.line).toBe(2);
  });

  it("adds up a code given twice", () => {
    const parsed = parse("310 2\n310 1");
    expect(parsed.threads).toEqual([{ code: "310", skeins: 3 }]);
    expect(parsed.reports).toEqual([]);
    expect(parsed.notes).toEqual([]);
  });

  it("caps a sum at the maximum and says so", () => {
    const parsed = parse("310 60\n310 50");
    expect(parsed.threads).toEqual([{ code: "310", skeins: 99 }]);
    expect(parsed.notes).toHaveLength(1);
    expect(parsed.notes[0]).toContain("310");
    expect(parsed.reports).toEqual([]);
  });

  it("adds up a code typed in two cases", () => {
    expect(parse("blanc 1\nBLANC 2").threads).toEqual([{ code: "Blanc", skeins: 3 }]);
  });

  it.each(["", "\n , ;", "   ", ";;;", "\n\n"])("finds nothing in %j and reports nothing", (text) => {
    const parsed = parse(text);
    expect(parsed.threads).toEqual([]);
    expect(parsed.reports).toEqual([]);
    expect(parsed.notes).toEqual([]);
  });

  it("reads Windows line endings", () => {
    const parsed = parse("310 2\r\n321\r\n");
    expect(parsed.threads).toEqual([
      { code: "310", skeins: 2 },
      { code: "321", skeins: 1 },
    ]);
    expect(parsed.reports).toEqual([]);
  });

  it("reads a lone carriage return as a line break", () => {
    const parsed = parse("310\r321\r9999");
    expect(parsed.threads).toEqual([
      { code: "310", skeins: 1 },
      { code: "321", skeins: 1 },
    ]);
    expect(parsed.reports.map((report) => report.line)).toEqual([3]);
  });

  it("reads nothing when no code is known", () => {
    const parsed = parseStashText("310", [], BOUNDS);
    expect(parsed.threads).toEqual([]);
    expect(parsed.reports).toHaveLength(1);
  });
});

describe("formatting stash text", () => {
  it("writes one `code skeins` line per thread, with no trailing newline", () => {
    expect(
      formatStashText([
        { code: "310", skeins: 3 },
        { code: "321", skeins: 1 },
      ]),
    ).toBe("310 3\n321 1");
  });

  it("writes nothing for an empty stash", () => {
    expect(formatStashText([])).toBe("");
  });

  it("parses back to the same threads in the same order", () => {
    const threads = [
      { code: "Blanc", skeins: 4 },
      { code: "310", skeins: 1 },
      { code: "797", skeins: 99 },
    ];
    const parsed = parse(formatStashText(threads));
    expect(parsed.threads).toEqual(threads);
    expect(parsed.reports).toEqual([]);
    expect(parsed.notes).toEqual([]);
  });
});
