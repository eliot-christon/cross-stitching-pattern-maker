import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { gridPixels } from "./grid";
import type { KeyEntry, Pattern } from "./pattern";
import { PatternPreview } from "./PatternPreview";

function makePattern(overrides: Partial<Pattern> = {}): Pattern {
  const key: KeyEntry[] = [
    { code: "321", name: "Red", rgb: [199, 43, 59], stitches: 5, skeins: 1, symbol: "Z", symbol_ink: "white", owned: 0, to_buy: 1 },
    { code: "310", name: "Black", rgb: [0, 0, 0], stitches: 9, skeins: 2, symbol: "A", symbol_ink: "white", owned: 0, to_buy: 2 },
  ];
  return {
    width: 40,
    height: 20,
    fabric_count: 14,
    grid: [[0, 1, null]],
    key,
    total_stitches: 123,
    finished_size: { width_in: 9.99, height_in: 5.04, width_cm: 25.4, height_cm: 12.7 },
    isolated_stitches: { before: 0, after: 0 },
    converted: null,
    changed_cells: [],
    shopping: { threads: 2, skeins: 3 },
    ...overrides,
  };
}

function keyRows(): HTMLElement[] {
  const table = screen.getByRole("table", { name: "Thread key" });
  return within(table).getAllByRole("row");
}

function cellTexts(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole("cell")
    .map((c) => c.textContent ?? "");
}

describe("PatternPreview", () => {
  it("renders the grid canvas with an accessible name, without a canvas context", () => {
    render(<PatternPreview pattern={makePattern()} />);

    expect(screen.getByRole("img", { name: /^Pattern preview/ })).toBeInTheDocument();
  });

  it("lists key rows in the response order, not sorted by stitches", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const rows = keyRows();

    expect(rows).toHaveLength(3);
    const codes = rows.slice(1).map((row) => cellTexts(row).join("|"));
    expect(codes[0]).toContain("321");
    expect(codes[1]).toContain("310");
    expect(codes[0]).not.toContain("310");
  });

  it("shows code, name, stitches and skeins as given", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const rows = keyRows();
    const first = rows[1];
    const second = rows[2];
    if (first === undefined || second === undefined) {
      throw new Error("key rows missing");
    }

    expect(cellTexts(first)).toContain("321");
    expect(cellTexts(first)).toContain("Red");
    expect(cellTexts(first)).toContain("5");
    expect(cellTexts(first)).toContain("1");
    expect(cellTexts(second)).toContain("310");
    expect(cellTexts(second)).toContain("Black");
    expect(cellTexts(second)).toContain("9");
    expect(cellTexts(second)).toContain("2");
  });

  it("puts each value under its own column header", () => {
    render(<PatternPreview pattern={makePattern()} />);

    // Read every row by header name, so stitches and skeins cannot swap unnoticed.
    const [header, ...body] = keyRows().map((row) =>
      Array.from(row.children).map((cell) => cell.textContent ?? ""),
    );
    if (header === undefined) {
      throw new Error("header row missing");
    }
    const byColumn = body.map((cells) =>
      Object.fromEntries(header.map((name, i) => [name, cells[i]])),
    );

    expect(byColumn).toEqual([
      expect.objectContaining({ Code: "321", Name: "Red", Stitches: "5", Skeins: "1" }),
      expect.objectContaining({ Code: "310", Name: "Black", Stitches: "9", Skeins: "2" }),
    ]);
  });

  it("gives each swatch its entry's rgb as given, hidden from assistive tech", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const swatches = keyRows()
      .slice(1)
      .map((row) => row.querySelector(".swatch"));

    expect(swatches.map((swatch) => (swatch as HTMLElement | null)?.style.backgroundColor)).toEqual([
      "rgb(199, 43, 59)",
      "rgb(0, 0, 0)",
    ]);
    for (const swatch of swatches) {
      expect(swatch).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("keeps the key a table with its column headers", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const table = screen.getByRole("table", { name: "Thread key" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Symbol", "Code", "Name", "Stitches", "Skeins"]);
  });

  it("opens in the colour view and offers the symbol view", () => {
    render(<PatternPreview pattern={makePattern()} />);

    expect(screen.getByRole("radio", { name: "Colours" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Symbols" })).not.toBeChecked();
    expect(screen.getByRole("img", { name: /^Pattern preview/ })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /^Pattern symbols/ })).not.toBeInTheDocument();
  });

  it("switches to the symbol view and back", () => {
    render(<PatternPreview pattern={makePattern()} />);

    fireEvent.click(screen.getByRole("radio", { name: "Symbols" }));

    expect(screen.getByRole("radio", { name: "Symbols" })).toBeChecked();
    expect(screen.getByRole("img", { name: "Pattern symbols, 40 x 20 stitches" })).toBeVisible();
    expect(screen.queryByRole("img", { name: /^Pattern preview/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Colours" }));

    expect(screen.getByRole("img", { name: /^Pattern preview/ })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /^Pattern symbols/ })).not.toBeInTheDocument();
  });

  it("shows every key row with its symbol, as given and in order, in both views", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const rowsByColumn = () => {
      const [header, ...body] = keyRows().map((row) =>
        Array.from(row.children).map((cell) => cell.textContent ?? ""),
      );
      if (header === undefined) {
        throw new Error("header row missing");
      }
      return body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])));
    };
    const expected = [
      { "": "", Symbol: "Z", Code: "321", Name: "Red", Stitches: "5", Skeins: "1" },
      { "": "", Symbol: "A", Code: "310", Name: "Black", Stitches: "9", Skeins: "2" },
    ];

    expect(rowsByColumn()).toEqual(expected);

    fireEvent.click(screen.getByRole("radio", { name: "Symbols" }));

    expect(rowsByColumn()).toEqual(expected);
  });

  it("has the column headers Symbol, Code, Name, Stitches and Skeins", () => {
    render(<PatternPreview pattern={makePattern()} />);

    const table = screen.getByRole("table", { name: "Thread key" });
    for (const name of ["Symbol", "Code", "Name", "Stitches", "Skeins"]) {
      expect(within(table).getByRole("columnheader", { name })).toBeInTheDocument();
    }
  });

  it("shows the finished size from the response, not width / fabric_count", () => {
    render(<PatternPreview pattern={makePattern()} />);

    expect(screen.getByText("10.0 x 5.0 in")).toBeInTheDocument();
    expect(screen.getByText("25.4 x 12.7 cm")).toBeInTheDocument();
  });

  it("shows total_stitches as returned even when the key sums to something else", () => {
    render(<PatternPreview pattern={makePattern({ total_stitches: 123 })} />);

    expect(screen.getByText("123 stitches in total")).toBeInTheDocument();
  });

  it("shows the isolated stitches before and after cleanup as returned", () => {
    const isolated_stitches = { before: 42, after: 7 };
    render(<PatternPreview pattern={makePattern({ isolated_stitches })} />);

    expect(screen.getByText("42 before cleanup")).toBeInTheDocument();
    expect(screen.getByText("7 after cleanup")).toBeInTheDocument();
  });

  it("shows width x height and the fabric count as given", () => {
    render(<PatternPreview pattern={makePattern()} />);

    expect(screen.getByText("40 x 20 stitches")).toBeInTheDocument();
    expect(screen.getByText("14 count")).toBeInTheDocument();
  });

  it("renders an empty key and all-null grid with a header row only and total 0", () => {
    render(
      <PatternPreview
        pattern={makePattern({
          width: 2,
          height: 1,
          grid: [[null, null]],
          key: [],
          total_stitches: 0,
        })}
      />,
    );

    expect(keyRows()).toHaveLength(1);
    expect(screen.getByText("0 stitches in total")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /^Pattern preview/ })).toBeInTheDocument();
  });
});

describe("PatternPreview before and after cleanup", () => {
  /** 3 x 1: the cleaned grid holds red, black, bare; before cleanup the black cell was white. */
  function cleanedPattern(): Pattern {
    return makePattern({
      width: 3,
      height: 1,
      grid: [[0, 1, null]],
      converted: {
        grid: [[0, 2, null]],
        key: [
          { code: "321", name: "Red", rgb: [199, 43, 59], stitches: 1, skeins: 1, symbol: "Z", symbol_ink: "white", owned: 0, to_buy: 1 },
          { code: "310", name: "Black", rgb: [0, 0, 0], stitches: 0, skeins: 0, symbol: "A", symbol_ink: "white", owned: 0, to_buy: 0 },
          { code: "Blanc", name: "White", rgb: [252, 251, 248], stitches: 1, skeins: 1, symbol: "B", symbol_ink: "black", owned: 0, to_buy: 1 },
        ],
        total_stitches: 2,
      },
    });
  }

  /** A 2D context on every canvas, recording each image put, in order; the rest is ignored. */
  function stubCanvas() {
    vi.stubGlobal(
      "ImageData",
      class {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );
    const painted: Uint8ClampedArray[] = [];
    const context = new Proxy(
      {
        putImageData: (image: { data: Uint8ClampedArray }) => {
          painted.push(image.data);
        },
        createPattern: () => null,
      } as Record<string | symbol, unknown>,
      {
        get: (target, prop) => (prop in target ? target[prop] : () => undefined),
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => context) as unknown as HTMLCanvasElement["getContext"],
    );
    // The viewer needs a size to draw anything.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
    return painted;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the after grid, with a switch to the before grid, when the response has converted", () => {
    render(<PatternPreview pattern={cleanedPattern()} />);

    expect(screen.getAllByRole("img").map((image) => image.getAttribute("aria-label"))).toEqual([
      "After cleanup, 3 x 1 stitches",
    ]);
    expect(screen.getByRole("radio", { name: "After cleanup" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Before cleanup" }));

    expect(screen.getAllByRole("img").map((image) => image.getAttribute("aria-label"))).toEqual([
      "Before cleanup, 3 x 1 stitches",
    ]);
  });

  it("shows one grid, named as without cleanup, when converted is null", () => {
    render(<PatternPreview pattern={makePattern({ converted: null })} />);

    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAccessibleName("Pattern preview, 40 x 20 stitches");
    expect(screen.queryByText("Before cleanup")).not.toBeInTheDocument();
  });

  it("paints the before grid from converted and the after grid from the top level", () => {
    const painted = stubCanvas();
    const pattern = cleanedPattern();
    const converted = pattern.converted;
    if (converted === null) {
      throw new Error("fixture has no converted pattern");
    }
    const before = gridPixels({ width: 3, height: 1, grid: converted.grid, key: converted.key });
    const after = gridPixels(pattern);
    // The fixture's two grids differ, so the images cannot pass by swapping.
    expect(Array.from(before)).not.toEqual(Array.from(after));

    render(<PatternPreview pattern={pattern} />);
    expect(painted.map((d) => Array.from(d))).toEqual([Array.from(after)]);

    fireEvent.click(screen.getByRole("radio", { name: "Before cleanup" }));
    expect(painted.map((d) => Array.from(d))).toEqual([Array.from(after), Array.from(before)]);
  });

  it("does not rebuild the grid image when shown again with the same pattern", () => {
    const painted = stubCanvas();
    const pattern = cleanedPattern();

    const { rerender } = render(<PatternPreview pattern={pattern} />);
    rerender(<PatternPreview pattern={pattern} />);

    expect(painted).toHaveLength(1);
  });

  it("shows one symbol grid, the cleaned one, in the symbol view", () => {
    render(<PatternPreview pattern={cleanedPattern()} />);

    fireEvent.click(screen.getByRole("radio", { name: "Symbols" }));

    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAccessibleName("Pattern symbols, 3 x 1 stitches");
  });

  it("lists the cleaned key only, not the threads cleanup removed", () => {
    render(<PatternPreview pattern={cleanedPattern()} />);

    const codes = keyRows()
      .slice(1)
      .map((row) => cellTexts(row)[2]);
    expect(codes).toEqual(["321", "310"]);
    expect(screen.queryByText("Blanc")).not.toBeInTheDocument();
    expect(screen.getByText("123 stitches in total")).toBeInTheDocument();
  });
});

describe("PatternPreview key entries", () => {
  it("ask to replace their thread on click and on Enter", () => {
    const onReplace = vi.fn();
    render(<PatternPreview pattern={makePattern()} onReplace={onReplace} />);
    const rows = keyRows();

    fireEvent.click(within(rows[2] as HTMLElement).getByRole("cell", { name: "310" }));
    fireEvent.keyDown(rows[1] as HTMLElement, { key: "Enter" });

    expect(onReplace.mock.calls.map(([entry]) => (entry as KeyEntry).code)).toEqual(["310", "321"]);
  });
});

describe("PatternPreview with a stash", () => {
  const BADGED: KeyEntry[] = [
    { code: "310", name: "Black", rgb: [0, 0, 0], stitches: 9, skeins: 2, symbol: "A", symbol_ink: "white", owned: 2, to_buy: 0 },
    { code: "321", name: "Red", rgb: [199, 43, 59], stitches: 5, skeins: 3, symbol: "Z", symbol_ink: "white", owned: 1, to_buy: 2 },
    { code: "666", name: "Bright Red", rgb: [227, 29, 66], stitches: 1, skeins: 1, symbol: "B", symbol_ink: "white", owned: 0, to_buy: 1 },
  ];

  function setClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
    Object.defineProperty(navigator, "clipboard", {
      value: writeText === undefined ? undefined : { writeText },
      configurable: true,
    });
  }

  afterEach(() => {
    setClipboard(undefined);
  });

  it("marks each entry In stash, Short by N or Buy N, in a column the cards label", () => {
    render(<PatternPreview pattern={makePattern({ key: BADGED, shopping: { threads: 2, skeins: 3 } })} marked />);

    const [header, ...rows] = keyRows();
    expect(within(header as HTMLElement).getByRole("columnheader", { name: "Stash" })).toBeInTheDocument();
    expect(rows.map((row) => cellTexts(row).at(-1))).toEqual(["In stash", "Short by 2", "Buy 1"]);
    const badgeCell = within(rows[0] as HTMLElement).getAllByRole("cell").at(-1);
    expect(badgeCell).toHaveAttribute("data-label", "Stash");
  });

  it.each([
    [{ threads: 4, skeins: 7 }, "Shopping list: 4 threads, 7 skeins"],
    [{ threads: 1, skeins: 1 }, "Shopping list: 1 thread, 1 skein"],
    [{ threads: 0, skeins: 0 }, "Shopping list: nothing to buy"],
  ])("says the shopping list %o as %s", (shopping, line) => {
    render(<PatternPreview pattern={makePattern({ shopping })} marked />);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("shows no badge and no shopping line without a stash", () => {
    render(<PatternPreview pattern={makePattern({ key: BADGED })} />);

    const [header, ...rows] = keyRows();
    expect(within(header as HTMLElement).queryByRole("columnheader", { name: "Stash" })).toBeNull();
    expect(rows.every((row) => !/In stash|Short by|Buy/.test(row.textContent ?? ""))).toBe(true);
    expect(screen.queryByText(/Shopping list/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy shopping list" })).toBeNull();
  });

  it("copies the entries to buy, one code and skeins line each in key order", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    setClipboard(writeText);
    render(<PatternPreview pattern={makePattern({ key: BADGED, shopping: { threads: 2, skeins: 3 } })} marked />);

    fireEvent.click(screen.getByRole("button", { name: "Copy shopping list" }));
    expect(await screen.findByText(/^Copied/)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("321 2\n666 1");
  });

  it("shows the list to copy by hand when the clipboard refuses", async () => {
    setClipboard(() => Promise.reject(new Error("denied")));
    render(<PatternPreview pattern={makePattern({ key: BADGED, shopping: { threads: 2, skeins: 3 } })} marked />);

    fireEvent.click(screen.getByRole("button", { name: "Copy shopping list" }));
    const field = await screen.findByRole("textbox", { name: "The shopping list as text: select it and copy it" });
    expect(field).toHaveValue("321 2\n666 1");
  });

  it("offers no copy with nothing to buy", () => {
    render(<PatternPreview pattern={makePattern({ shopping: { threads: 0, skeins: 0 } })} marked />);
    expect(screen.queryByRole("button", { name: "Copy shopping list" })).toBeNull();
  });
});
