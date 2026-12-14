import { skeinsMessage, type SkeinBounds, type StashEntry } from "./stashText";

/**
 * The user's stashes: the threads they own, with the skeins of each, kept in this browser.
 * The operations are pure (state in, new state out, storage untouched); `loadStashes` and
 * `saveStashes` are the only ones that touch `localStorage`, and neither ever throws.
 *
 * This is the page's own stored data, so a read never loses it: a stored value it cannot
 * read gives no stashes and a notice, and is copied to a backup key before anything is
 * written over it: `STASHES_BACKUP_KEY`, or the first free one after it (`.2`, `.3`...),
 * so a backup is never written over either. Codes are not checked here: the DMC table may not have
 * loaded, and the API names any code it does not know.
 */

export const STASHES_KEY = "cross-stitch.stashes";
/** Where a stored value that could not be read is kept before it is written over; later
 * ones go to the first free key of `STASHES_BACKUP_KEY.2`, `.3` and so on. */
export const STASHES_BACKUP_KEY = "cross-stitch.stashes.unreadable";

const VERSION = 1;

export interface Stash {
  readonly name: string;
  /** In the order they were added; a code at most once. */
  readonly threads: readonly StashEntry[];
}

export interface StashState {
  /** In the order they were created. */
  readonly stashes: readonly Stash[];
  /** The active stash's name, or `null` for none. */
  readonly active: string | null;
  /** What the page should tell the user about storage. */
  readonly notices: readonly string[];
  /** The stored text that could not be read, until it is backed up. */
  readonly unreadable: string | null;
  /** Whether saving may write: `false` when storage could not even be read, so nothing
   * the page never saw is written over. */
  readonly writable: boolean;
}

/** An operation's outcome: on a refusal, `state` is the very state given and `error` why. */
export interface StashResult {
  readonly state: StashState;
  readonly error: string | null;
  /** What was done but changed, such as skeins capped at the maximum. */
  readonly notes: readonly string[];
}

const UNREADABLE =
  "Your saved stashes could not be read. They are kept aside, untouched, and the page starts with none.";
const NOT_KEPT = "This browser does not let the page keep stashes: they last until the page is closed.";

const EMPTY: StashState = { stashes: [], active: null, notices: [], unreadable: null, writable: true };

/** The stashes stored in this browser; never throws. */
export function loadStashes(): StashState {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STASHES_KEY);
  } catch {
    return { ...EMPTY, notices: [NOT_KEPT], writable: false };
  }
  if (raw === null) return EMPTY;
  const document = parseDocument(raw);
  if (document === null) return { ...EMPTY, notices: [UNREADABLE], unreadable: raw };
  const active = document.stashes.some((stash) => stash.name === document.active) ? document.active : null;
  return { ...EMPTY, stashes: document.stashes, active };
}

/** Writes `state` to this browser, backing up first any value that could not be read;
 * never throws. The state comes back with a notice when it cannot be kept. */
export function saveStashes(state: StashState): StashState {
  if (!state.writable) return state;
  let saved = state;
  try {
    if (state.unreadable !== null) {
      localStorage.setItem(freeBackupKey(), state.unreadable);
      saved = { ...state, unreadable: null };
    }
    const document = { version: VERSION, active: state.active, stashes: state.stashes };
    localStorage.setItem(STASHES_KEY, JSON.stringify(document));
    return saved;
  } catch {
    return saved.notices.includes(NOT_KEPT) ? saved : { ...saved, notices: [...saved.notices, NOT_KEPT] };
  }
}

/** The first backup key holding nothing. */
function freeBackupKey(): string {
  let key = STASHES_BACKUP_KEY;
  for (let number = 2; localStorage.getItem(key) !== null; number += 1) {
    key = `${STASHES_BACKUP_KEY}.${number}`;
  }
  return key;
}

interface StoredDocument {
  readonly active: string | null;
  readonly stashes: readonly Stash[];
}

/** A stored document of this version, or `null` for anything else. */
function parseDocument(raw: string): StoredDocument | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== VERSION) return null;
  const { active, stashes } = value;
  if (!(active === null || typeof active === "string") || !Array.isArray(stashes)) return null;
  if (!stashes.every(isStash) || !followsTheRules(stashes)) return null;
  return {
    active,
    stashes: stashes.map((stash) => ({
      name: stash.name,
      threads: stash.threads.map((thread) => ({ code: thread.code, skeins: thread.skeins })),
    })),
  };
}

/** Whether names are unique ignoring case and no stash holds a code twice, as every
 * operation keeps them. */
function followsTheRules(stashes: readonly Stash[]): boolean {
  const names = new Set(stashes.map((stash) => stash.name.toLowerCase()));
  return (
    names.size === stashes.length &&
    stashes.every((stash) => new Set(stash.threads.map((thread) => thread.code)).size === stash.threads.length)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStash(value: unknown): value is Stash {
  return isRecord(value) && typeof value.name === "string" && Array.isArray(value.threads) && value.threads.every(isEntry);
}

function isEntry(value: unknown): value is StashEntry {
  return isRecord(value) && typeof value.code === "string" && Number.isInteger(value.skeins);
}

function done(state: StashState, notes: readonly string[] = []): StashResult {
  return { state, error: null, notes };
}

function refused(state: StashState, error: string): StashResult {
  return { state, error, notes: [] };
}

function nameTaken(state: StashState, name: string, except?: string): boolean {
  const key = name.toLowerCase();
  return state.stashes.some((stash) => stash.name !== except && stash.name.toLowerCase() === key);
}

/** Why `name` (trimmed) cannot name a stash, or `null` when it can. */
function nameProblem(state: StashState, name: string, except?: string): string | null {
  if (name === "") return "Give the stash a name.";
  if (nameTaken(state, name, except)) return `There is already a stash named "${name}".`;
  return null;
}

/** A new, empty stash, made active when it is the first. */
export function createStash(state: StashState, name: string): StashResult {
  const trimmed = name.trim();
  const problem = nameProblem(state, trimmed);
  if (problem !== null) return refused(state, problem);
  return done({
    ...state,
    stashes: [...state.stashes, { name: trimmed, threads: [] }],
    active: state.stashes.length === 0 ? trimmed : state.active,
  });
}

export function renameStash(state: StashState, from: string, to: string): StashResult {
  if (!state.stashes.some((stash) => stash.name === from)) return refused(state, noStash(from));
  const trimmed = to.trim();
  const problem = nameProblem(state, trimmed, from);
  if (problem !== null) return refused(state, problem);
  return done({
    ...state,
    stashes: state.stashes.map((stash) => (stash.name === from ? { ...stash, name: trimmed } : stash)),
    active: state.active === from ? trimmed : state.active,
  });
}

/** The state without the stash `name`; deleting the active one leaves none active. */
export function deleteStash(state: StashState, name: string): StashResult {
  if (!state.stashes.some((stash) => stash.name === name)) return refused(state, noStash(name));
  return done({
    ...state,
    stashes: state.stashes.filter((stash) => stash.name !== name),
    active: state.active === name ? null : state.active,
  });
}

/** Makes `name` the active stash, or none for `null`. */
export function setActiveStash(state: StashState, name: string | null): StashResult {
  if (name !== null && !state.stashes.some((stash) => stash.name === name)) return refused(state, noStash(name));
  return done({ ...state, active: name });
}

export function addThread(
  state: StashState,
  stash: string,
  code: string,
  skeins: number,
  bounds: SkeinBounds,
): StashResult {
  const problem = skeinsProblem(skeins, bounds);
  if (problem !== null) return refused(state, problem);
  return withThreads(state, stash, (threads) =>
    threads.some((thread) => thread.code === code)
      ? `${code} is already in the stash.`
      : [...threads, { code, skeins }],
  );
}

export function setSkeins(
  state: StashState,
  stash: string,
  code: string,
  skeins: number,
  bounds: SkeinBounds,
): StashResult {
  const problem = skeinsProblem(skeins, bounds);
  if (problem !== null) return refused(state, problem);
  return withThreads(state, stash, (threads) =>
    threads.some((thread) => thread.code === code)
      ? threads.map((thread) => (thread.code === code ? { code, skeins } : thread))
      : `${code} is not in the stash.`,
  );
}

export function removeThread(state: StashState, stash: string, code: string): StashResult {
  return withThreads(state, stash, (threads) => threads.filter((thread) => thread.code !== code));
}

/** Sets each pasted thread to its pasted skeins, new ones after the others; a thread not
 * pasted is kept as it is. */
export function mergeIntoStash(state: StashState, stash: string, pasted: readonly StashEntry[]): StashResult {
  return withThreads(state, stash, (threads) => combine(threads, pasted, (_held, count) => count));
}

/** Adds each pasted thread's skeins to those held (none when absent), at most `bounds.max`
 * with a note; a thread not pasted is kept as it is. */
export function addToStash(
  state: StashState,
  stash: string,
  pasted: readonly StashEntry[],
  bounds: SkeinBounds,
): StashResult {
  const notes: string[] = [];
  const result = withThreads(state, stash, (threads) =>
    combine(threads, pasted, (held, count, code) => {
      if (held + count <= bounds.max) return held + count;
      notes.push(`${code}: more than ${bounds.max} skeins, kept at ${bounds.max}`);
      return bounds.max;
    }),
  );
  return result.error === null ? { ...result, notes } : result;
}

/** `threads` with each pasted code's skeins from `count(held, pasted, code)`, a code not
 * held yet appended with 0 held. */
function combine(
  threads: readonly StashEntry[],
  pasted: readonly StashEntry[],
  count: (held: number, pasted: number, code: string) => number,
): StashEntry[] {
  const skeins = new Map(threads.map((thread) => [thread.code, thread.skeins]));
  for (const entry of pasted) {
    skeins.set(entry.code, count(skeins.get(entry.code) ?? 0, entry.skeins, entry.code));
  }
  return [...skeins].map(([code, held]) => ({ code, skeins: held }));
}

/** The state with stash `name`'s threads changed by `change`, which may refuse with a
 * reason instead. */
function withThreads(
  state: StashState,
  name: string,
  change: (threads: readonly StashEntry[]) => readonly StashEntry[] | string,
): StashResult {
  const stash = state.stashes.find((candidate) => candidate.name === name);
  if (stash === undefined) return refused(state, noStash(name));
  const threads = change(stash.threads);
  if (typeof threads === "string") return refused(state, threads);
  return done({
    ...state,
    stashes: state.stashes.map((candidate) => (candidate === stash ? { ...stash, threads } : candidate)),
  });
}

function skeinsProblem(skeins: number, bounds: SkeinBounds): string | null {
  return Number.isInteger(skeins) && skeins >= bounds.min && skeins <= bounds.max ? null : skeinsMessage(bounds);
}

function noStash(name: string): string {
  return `There is no stash named "${name}".`;
}
