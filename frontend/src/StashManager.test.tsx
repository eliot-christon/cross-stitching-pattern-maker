import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DmcThread } from "./api";
import { StashSection, useStashStore } from "./StashManager";
import { STASHES_KEY } from "./stashes";
import { clearThreadTable } from "./ThreadPicker";

const TABLE: DmcThread[] = [
  { code: "B5200", name: "Snow White", rgb: [255, 255, 255] },
  { code: "Blanc", name: "White", rgb: [252, 251, 248] },
  { code: "310", name: "Black", rgb: [0, 0, 0] },
  { code: "321", name: "Red", rgb: [199, 43, 59] },
  { code: "666", name: "Bright Red", rgb: [227, 29, 66] },
];

const SKEINS = { min: 1, max: 99, step: 1, default: 1 };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubTable(response: () => Response = () => json(200, TABLE)) {
  const fetchMock = vi.fn(() => Promise.resolve(response()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The section as the page holds it: its state from `useStashStore`. */
function Harness() {
  const [state, setState] = useStashStore();
  return <StashSection state={state} onChange={setState} skeins={SKEINS} />;
}

function openManager() {
  fireEvent.click(screen.getByRole("button", { name: "Manage stashes" }));
  return screen.getByRole("dialog", { name: "Stashes" });
}

function create(dialog: HTMLElement, name: string) {
  fireEvent.change(within(dialog).getByRole("textbox", { name: "New stash" }), {
    target: { value: name },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
}

async function addThread(dialog: HTMLElement, query: string, label: string) {
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Add a thread by code or name" }), {
    target: { value: query },
  });
  fireEvent.click(await within(dialog).findByRole("button", { name: label }));
}

function skeinsField(dialog: HTMLElement, code: string): HTMLInputElement {
  return within(dialog).getByRole("spinbutton", { name: `Skeins of ${code}` });
}

function setClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText === undefined ? undefined : { writeText },
    configurable: true,
  });
}

beforeEach(() => {
  localStorage.clear();
  clearThreadTable();
  stubTable();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setClipboard(undefined);
});

describe("StashSection", () => {
  it("shows No stash and no choice when there is none", () => {
    render(<Harness />);
    expect(screen.getByText("No stash")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Active stash" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Active stash" })).toBeNull();
    const dialog = openManager();
    expect(within(dialog).getByText("No stash yet: name one to start.")).toBeInTheDocument();
  });

  it("makes the first stash created active, and keeps it across a reload", () => {
    const { unmount } = render(<Harness />);
    create(openManager(), "Home");
    expect(screen.getByRole("radio", { name: "Home" })).toBeChecked();
    unmount();
    render(<Harness />);
    expect(screen.getByRole("radio", { name: "Home" })).toBeChecked();
    expect(localStorage.getItem(STASHES_KEY)).toContain("Home");
  });

  it("lets the active stash be chosen, or none", () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    create(dialog, "Kit");
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(screen.getByRole("radio", { name: "Kit" }));
    expect(screen.getByRole("radio", { name: "Kit" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "No stash" }));
    expect(screen.getByRole("radio", { name: "No stash" })).toBeChecked();
  });
});

describe("StashManager", () => {
  it("refuses a name already taken, ignoring case", () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    create(dialog, "  home ");
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: /^Rename / })).toHaveLength(1);
  });

  it("renames a stash, and the name survives a reload", () => {
    const { unmount } = render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename Home" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New name for Home" }), {
      target: { value: "Grandma's kit" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
    expect(within(dialog).getByRole("button", { name: "Grandma's kit" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Home" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Grandma's kit" })).toBeChecked();
    unmount();
    render(<Harness />);
    expect(screen.getByRole("radio", { name: "Grandma's kit" })).toBeChecked();
  });

  it("asks before deleting a stash, naming it and its threads", async () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Grandma's kit");
    await addThread(dialog, "310", "Add 310 Black");
    await addThread(dialog, "321", "Add 321 Red");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Grandma's kit" }));
    expect(within(dialog).getByText(`Delete "Grandma's kit" and its 2 threads?`)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(within(dialog).getByRole("button", { name: "Grandma's kit" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Grandma's kit" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(within(dialog).queryByRole("button", { name: "Grandma's kit" })).toBeNull();
    expect(within(dialog).getByText("No stash yet: name one to start.")).toBeInTheDocument();
    expect(screen.getByText("No stash")).toBeInTheDocument();
  });

  it("makes another stash active", () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    create(dialog, "Kit");
    expect(within(dialog).getByText("Active")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Make Kit active" }));
    expect(within(dialog).getByRole("button", { name: "Make Home active" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Kit" })).toBeChecked();
  });

  it("adds a thread from the search, sets its skeins within the bounds and removes it", async () => {
    const { unmount } = render(<Harness />);
    let dialog = openManager();
    create(dialog, "Home");
    await addThread(dialog, "310", "Add 310 Black");
    expect(skeinsField(dialog, "310")).toHaveValue(1);
    expect(within(dialog).getByText("Black")).toBeInTheDocument();

    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Add a thread by code or name" }), {
      target: { value: "310" },
    });
    expect(within(dialog).queryByRole("button", { name: "Add 310 Black" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Increase Skeins of 310" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Increase Skeins of 310" }));
    expect(skeinsField(dialog, "310")).toHaveValue(3);
    unmount();
    render(<Harness />);
    dialog = openManager();
    expect(skeinsField(dialog, "310")).toHaveValue(3);

    fireEvent.change(skeinsField(dialog, "310"), { target: { value: "99" } });
    expect(within(dialog).getByRole("button", { name: "Increase Skeins of 310" })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove 310" }));
    expect(within(dialog).queryByRole("spinbutton", { name: "Skeins of 310" })).toBeNull();
  });

  it("copies the stash as text, or shows it to copy by hand", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    setClipboard(writeText);
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    await addThread(dialog, "310", "Add 310 Black");
    await addThread(dialog, "321", "Add 321 Red");
    fireEvent.change(skeinsField(dialog, "310"), { target: { value: "3" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "Copy as text" }));
    expect(await within(dialog).findByText(/^Copied/)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("310 3\n321 1");

    setClipboard(() => Promise.reject(new Error("denied")));
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy as text" }));
    const field = await within(dialog).findByRole("textbox", {
      name: "The stash as text: select it and copy it",
    });
    expect(field).toHaveValue("310 3\n321 1");
  });

  it("pastes codes and reports the entries it cannot read", async () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    fireEvent.click(within(dialog).getByRole("button", { name: "Paste codes" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Codes to paste" }), {
      target: { value: "666 2, 9999" },
    });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Apply" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(skeinsField(dialog, "666")).toHaveValue(2);
    expect(within(dialog).getByText(/^Line 1, "9999": /)).toBeInTheDocument();
  });

  it("sets the counts of threads already held, or adds to them", async () => {
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    await addThread(dialog, "310", "Add 310 Black");
    fireEvent.change(skeinsField(dialog, "310"), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Paste codes" }));
    const paste = (text: string) => {
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Codes to paste" }), {
        target: { value: text },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    };

    paste("310 1");
    expect(skeinsField(dialog, "310")).toHaveValue(1);

    fireEvent.change(skeinsField(dialog, "310"), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Add to counts" }));
    paste("310 1");
    expect(skeinsField(dialog, "310")).toHaveValue(3);
  });

  it("says so when the DMC table cannot be loaded, and does not paste", async () => {
    stubTable(() => json(500, { detail: "down" }));
    render(<Harness />);
    const dialog = openManager();
    create(dialog, "Home");
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Paste codes" }));
    expect(within(dialog).getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(
      within(dialog).getByText("Pasting needs the DMC table, which could not be loaded."),
    ).toBeInTheDocument();
  });

  it("closes on Escape and gives the focus back to Manage stashes", () => {
    render(<Harness />);
    const dialog = openManager();
    fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "New stash" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Stashes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Manage stashes" })).toHaveFocus();
  });
});
