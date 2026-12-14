import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addThread,
  addToStash,
  createStash,
  deleteStash,
  loadStashes,
  mergeIntoStash,
  removeThread,
  renameStash,
  saveStashes,
  setActiveStash,
  setSkeins,
  STASHES_BACKUP_KEY,
  STASHES_KEY,
  type StashState,
} from "./stashes";
import { parseStashText } from "./stashText";

const CODES = ["310", "321", "666", "Blanc"];
const BOUNDS = { min: 1, max: 99 };

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function pasted(text: string) {
  return parseStashText(text, CODES, BOUNDS).threads;
}

function stashOf(state: StashState, name: string) {
  return state.stashes.find((stash) => stash.name === name);
}

/** A saved state holding one active stash with the given threads. */
function withStash(name: string, threads: ReadonlyArray<readonly [string, number]>): StashState {
  let state = createStash(loadStashes(), name).state;
  for (const [code, skeins] of threads) {
    state = addThread(state, name, code, skeins, BOUNDS).state;
  }
  return saveStashes(state);
}

describe("an empty store", () => {
  it("has no stashes, none active and no notice", () => {
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.active).toBeNull();
    expect(state.notices).toEqual([]);
  });
});

describe("creating, renaming and deleting stashes", () => {
  it("makes the first stash active and keeps it across a reload", () => {
    const result = createStash(loadStashes(), "Home");
    expect(result.error).toBeNull();
    expect(result.state.active).toBe("Home");
    saveStashes(result.state);

    const reloaded = loadStashes();
    expect(reloaded.stashes.map((stash) => stash.name)).toEqual(["Home"]);
    expect(reloaded.active).toBe("Home");
    expect(reloaded.notices).toEqual([]);
  });

  it("does not make a second stash active", () => {
    const state = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    expect(state.active).toBe("Home");
    expect(state.stashes.map((stash) => stash.name)).toEqual(["Home", "Work"]);
  });

  it("trims names", () => {
    const state = createStash(loadStashes(), "  Home  ").state;
    expect(state.stashes.map((stash) => stash.name)).toEqual(["Home"]);
    expect(state.active).toBe("Home");
  });

  it("refuses a duplicate name ignoring case and spaces, leaving the state as it was", () => {
    const before = createStash(loadStashes(), "Home").state;
    const result = createStash(before, " home ");
    expect(result.error).toBeTruthy();
    expect(result.state).toBe(before);
  });

  it.each(["", "   "])("refuses the empty name %j", (name) => {
    const before = loadStashes();
    const result = createStash(before, name);
    expect(result.error).toBeTruthy();
    expect(result.state).toBe(before);
  });

  it("renames to a free name, keeps the threads and the active one, and survives a reload", () => {
    const before = withStash("Home", [["310", 2]]);
    const result = renameStash(before, "Home", "Cabin");
    expect(result.error).toBeNull();
    expect(result.state.active).toBe("Cabin");
    saveStashes(result.state);

    const reloaded = loadStashes();
    expect(reloaded.stashes.map((stash) => stash.name)).toEqual(["Cabin"]);
    expect(stashOf(reloaded, "Cabin")?.threads).toEqual([{ code: "310", skeins: 2 }]);
    expect(reloaded.active).toBe("Cabin");
  });

  it("refuses a rename to another stash's name or to nothing", () => {
    const before = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    const taken = renameStash(before, "Work", "HOME");
    expect(taken.error).toBeTruthy();
    expect(taken.state).toBe(before);
    const empty = renameStash(before, "Work", " ");
    expect(empty.error).toBeTruthy();
    expect(empty.state).toBe(before);
  });

  it("allows renaming a stash to a different case of its own name", () => {
    const before = createStash(loadStashes(), "Home").state;
    const result = renameStash(before, "Home", "HOME");
    expect(result.error).toBeNull();
    expect(result.state.stashes.map((stash) => stash.name)).toEqual(["HOME"]);
  });

  it("leaves none active when the active stash is deleted", () => {
    const both = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    const result = deleteStash(both, "Home");
    expect(result.state.stashes.map((stash) => stash.name)).toEqual(["Work"]);
    expect(result.state.active).toBeNull();
  });

  it("keeps the active stash when another is deleted", () => {
    const both = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    const result = deleteStash(both, "Work");
    expect(result.state.stashes.map((stash) => stash.name)).toEqual(["Home"]);
    expect(result.state.active).toBe("Home");
  });

  it("sets another stash active, and none", () => {
    const both = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    expect(setActiveStash(both, "Work").state.active).toBe("Work");
    expect(setActiveStash(both, null).state.active).toBeNull();
  });

  it("does not activate a stash that does not exist", () => {
    const before = createStash(loadStashes(), "Home").state;
    const result = setActiveStash(before, "Nowhere");
    expect(result.error).toBeTruthy();
    expect(result.state.active).toBe("Home");
  });

  it("keeps the active choice across a reload when it was changed", () => {
    const both = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    saveStashes(setActiveStash(both, "Work").state);
    expect(loadStashes().active).toBe("Work");
  });

  it("keeps no active stash across a reload when none was", () => {
    const state = createStash(loadStashes(), "Home").state;
    saveStashes(setActiveStash(state, null).state);
    expect(loadStashes().active).toBeNull();
  });
});

describe("threads in a stash", () => {
  it("adds a thread once however many times it is added", () => {
    let state = createStash(loadStashes(), "Home").state;
    state = addThread(state, "Home", "310", 1, BOUNDS).state;
    state = addThread(state, "Home", "310", 1, BOUNDS).state;
    expect(stashOf(state, "Home")?.threads.filter((thread) => thread.code === "310")).toHaveLength(
      1,
    );
  });

  it("keeps the order threads were added in", () => {
    const state = withStash("Home", [
      ["666", 1],
      ["310", 2],
      ["321", 3],
    ]);
    expect(stashOf(state, "Home")?.threads.map((thread) => thread.code)).toEqual([
      "666",
      "310",
      "321",
    ]);
  });

  it("sets the skeins, 99 accepted", () => {
    const before = withStash("Home", [["310", 1]]);
    const result = setSkeins(before, "Home", "310", 99, BOUNDS);
    expect(result.error).toBeNull();
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "310", skeins: 99 }]);
  });

  it.each([0, 100, -1, 2.5, Number.NaN])("refuses %s skeins and changes nothing", (skeins) => {
    const before = withStash("Home", [["310", 2]]);
    const result = setSkeins(before, "Home", "310", skeins, BOUNDS);
    expect(result.error).toBeTruthy();
    expect(result.state).toBe(before);
  });

  it("refuses to add a thread with skeins out of bounds", () => {
    const before = createStash(loadStashes(), "Home").state;
    for (const skeins of [0, 100]) {
      const result = addThread(before, "Home", "310", skeins, BOUNDS);
      expect(result.error).toBeTruthy();
      expect(stashOf(result.state, "Home")?.threads).toEqual([]);
    }
  });

  it("uses the bounds the caller gives", () => {
    const before = createStash(loadStashes(), "Home").state;
    expect(addThread(before, "Home", "310", 5, { min: 1, max: 4 }).error).toBeTruthy();
  });

  it("removes a thread and keeps the others", () => {
    const before = withStash("Home", [
      ["310", 2],
      ["321", 1],
    ]);
    const result = removeThread(before, "Home", "310");
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "321", skeins: 1 }]);
  });

  it("keeps threads and skeins across a reload", () => {
    withStash("Home", [
      ["310", 2],
      ["Blanc", 7],
    ]);
    expect(stashOf(loadStashes(), "Home")?.threads).toEqual([
      { code: "310", skeins: 2 },
      { code: "Blanc", skeins: 7 },
    ]);
  });

  it("does not touch another stash", () => {
    let state = createStash(createStash(loadStashes(), "Home").state, "Work").state;
    state = addThread(state, "Home", "310", 2, BOUNDS).state;
    expect(stashOf(state, "Work")?.threads).toEqual([]);
  });

  it("does not change the state it is given", () => {
    const before = withStash("Home", [["310", 2]]);
    const snapshot = JSON.stringify(before);
    setSkeins(before, "Home", "310", 5, BOUNDS);
    removeThread(before, "Home", "310");
    addThread(before, "Home", "321", 1, BOUNDS);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});

describe("merging pasted text", () => {
  it("sets pasted counts, adds new codes and leaves the other threads", () => {
    const before = withStash("Home", [
      ["310", 2],
      ["666", 1],
    ]);
    const result = mergeIntoStash(before, "Home", pasted("310 5\n321"));
    expect(stashOf(result.state, "Home")?.threads).toEqual([
      { code: "310", skeins: 5 },
      { code: "666", skeins: 1 },
      { code: "321", skeins: 1 },
    ]);
  });

  it("can lower a count, since it sets it", () => {
    const before = withStash("Home", [["310", 9]]);
    const result = mergeIntoStash(before, "Home", pasted("310 2"));
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "310", skeins: 2 }]);
  });

  it("never removes a thread when nothing is pasted", () => {
    const before = withStash("Home", [["310", 2]]);
    const result = mergeIntoStash(before, "Home", []);
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "310", skeins: 2 }]);
  });
});

describe("adding pasted text", () => {
  it("adds pasted counts to the ones held, 0 when absent", () => {
    const before = withStash("Home", [
      ["310", 2],
      ["666", 1],
    ]);
    const result = addToStash(before, "Home", pasted("310 5\n321"), BOUNDS);
    const threads = stashOf(result.state, "Home")?.threads ?? [];
    expect(threads).toHaveLength(3);
    expect(threads).toContainEqual({ code: "310", skeins: 7 });
    expect(threads).toContainEqual({ code: "321", skeins: 1 });
    expect(threads).toContainEqual({ code: "666", skeins: 1 });
    expect(result.notes).toEqual([]);
  });

  it("caps at the maximum and says so", () => {
    const before = withStash("Home", [["310", 60]]);
    const result = addToStash(before, "Home", pasted("310 50"), BOUNDS);
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "310", skeins: 99 }]);
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]).toContain("310");
  });

  it("never removes a thread when nothing is pasted", () => {
    const before = withStash("Home", [["310", 2]]);
    const result = addToStash(before, "Home", [], BOUNDS);
    expect(stashOf(result.state, "Home")?.threads).toEqual([{ code: "310", skeins: 2 }]);
  });
});

describe("a stored value that cannot be read", () => {
  it("gives no stashes and a notice for text that is not JSON", () => {
    localStorage.setItem(STASHES_KEY, "not json");
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.active).toBeNull();
    expect(state.notices.length).toBeGreaterThan(0);
  });

  it("does not write anything just by reading it", () => {
    localStorage.setItem(STASHES_KEY, "not json");
    loadStashes();
    expect(localStorage.getItem(STASHES_KEY)).toBe("not json");
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBeNull();
  });

  it("copies the raw text to the backup key before the first write over it", () => {
    localStorage.setItem(STASHES_KEY, "not json");
    const created = createStash(loadStashes(), "Home").state;
    saveStashes(created);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe("not json");
    const main = localStorage.getItem(STASHES_KEY) ?? "";
    expect(main).not.toBe("not json");
    expect(main).toContain("Home");
    expect(stashOf(loadStashes(), "Home")).toBeDefined();
  });

  it("keeps the backup when a later write follows", () => {
    localStorage.setItem(STASHES_KEY, "not json");
    let state = saveStashes(createStash(loadStashes(), "Home").state);
    state = saveStashes(addThread(state, "Home", "310", 2, BOUNDS).state);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe("not json");
    expect(state.stashes).toHaveLength(1);
  });

  it("treats a document of an unknown version like an unreadable one", () => {
    const raw = JSON.stringify({ version: 999, stashes: [{ name: "Future", threads: [] }] });
    localStorage.setItem(STASHES_KEY, raw);
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.notices.length).toBeGreaterThan(0);

    saveStashes(createStash(state, "Home").state);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe(raw);
    expect(localStorage.getItem(STASHES_KEY)).toContain("Home");
  });

  it.each([
    ["a JSON value that is not an object", "42"],
    ["null", "null"],
    ["stashes that are not a list", JSON.stringify({ version: 1, stashes: "oops" })],
    ["a document without a version", JSON.stringify({ stashes: [] })],
  ])("treats %s as unreadable and backs it up", (_label, raw) => {
    localStorage.setItem(STASHES_KEY, raw);
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.notices.length).toBeGreaterThan(0);
    saveStashes(createStash(state, "Home").state);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe(raw);
  });

  it("does not check codes on load", () => {
    withStash("Home", [["310", 2]]);
    const raw = (localStorage.getItem(STASHES_KEY) ?? "").replace("310", "9999");
    localStorage.setItem(STASHES_KEY, raw);
    const state = loadStashes();
    expect(state.notices).toEqual([]);
    expect(stashOf(state, "Home")?.threads).toEqual([{ code: "9999", skeins: 2 }]);
  });

  it("does not throw when reading storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.notices.length).toBeGreaterThan(0);
  });
});

describe("storage that cannot be written", () => {
  it("works in memory and says the stashes will not be kept", () => {
    // jsdom's localStorage lives on Storage.prototype, so this is the way to make it throw.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const created = createStash(loadStashes(), "Home");
    expect(created.error).toBeNull();
    const withThread = addThread(created.state, "Home", "310", 2, BOUNDS).state;
    const saved = saveStashes(withThread);
    expect(stashOf(saved, "Home")?.threads).toEqual([{ code: "310", skeins: 2 }]);
    expect(saved.active).toBe("Home");
    expect(saved.notices.length).toBeGreaterThan(0);
  });

  it("keeps working on the state it returned, still in memory", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    let state = saveStashes(createStash(loadStashes(), "Home").state);
    state = saveStashes(addThread(state, "Home", "321", 3, BOUNDS).state);
    expect(stashOf(state, "Home")?.threads).toEqual([{ code: "321", skeins: 3 }]);
  });

  it("does not throw", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => saveStashes(createStash(loadStashes(), "Home").state)).not.toThrow();
  });
});

describe("never writing over what could not be kept aside", () => {
  it("writes nothing when storage could not even be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const state = saveStashes(createStash(loadStashes(), "Home").state);
    expect(setItem).not.toHaveBeenCalled();
    expect(stashOf(state, "Home")).toBeDefined();
    expect(state.notices.length).toBeGreaterThan(0);
  });

  it("leaves an unreadable value in place when its backup cannot be written", () => {
    localStorage.setItem(STASHES_KEY, "not json");
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STASHES_BACKUP_KEY) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const state = saveStashes(createStash(loadStashes(), "Home").state);
    expect(localStorage.getItem(STASHES_KEY)).toBe("not json");
    expect(stashOf(state, "Home")).toBeDefined();
    expect(state.notices.length).toBeGreaterThan(0);
  });
});


describe("several values that could not be read", () => {
  it("keeps every one, each under its own backup key", () => {
    localStorage.setItem(STASHES_KEY, "first unreadable");
    saveStashes(createStash(loadStashes(), "Home").state);
    localStorage.setItem(STASHES_KEY, "second unreadable");
    saveStashes(createStash(loadStashes(), "Work").state);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe("first unreadable");
    expect(localStorage.getItem(`${STASHES_BACKUP_KEY}.2`)).toBe("second unreadable");
    expect(stashOf(loadStashes(), "Work")).toBeDefined();
  });

  it.each([
    [
      "two stashes named alike",
      [
        { name: "Home", threads: [] },
        { name: "home", threads: [] },
      ],
    ],
    [
      "a code twice in one stash",
      [
        {
          name: "Home",
          threads: [
            { code: "310", skeins: 1 },
            { code: "310", skeins: 2 },
          ],
        },
      ],
    ],
  ])("treats a document with %s as unreadable and backs it up", (_label, stashes) => {
    const raw = JSON.stringify({ version: 1, active: null, stashes });
    localStorage.setItem(STASHES_KEY, raw);
    const state = loadStashes();
    expect(state.stashes).toEqual([]);
    expect(state.notices.length).toBeGreaterThan(0);
    saveStashes(createStash(state, "Cabin").state);
    expect(localStorage.getItem(STASHES_BACKUP_KEY)).toBe(raw);
  });
});
