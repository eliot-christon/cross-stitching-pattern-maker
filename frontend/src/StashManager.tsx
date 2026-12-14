import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { DmcThread, SettingLimits } from "./api";
import { Segmented, Stepper } from "./controls";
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
  type Stash,
  type StashResult,
  type StashState,
} from "./stashes";
import { formatStashText, parseStashText, type TextReport } from "./stashText";
import { Swatch } from "./swatch";
import { searchThreads, threadTable } from "./ThreadPicker";

/** Most search results shown at once; a narrower query finds the rest. */
const SEARCH_LIMIT = 30;

const NO_STASH = "";

/**
 * The stashes kept in this browser, and a setter that saves each new state before
 * showing it (so a notice from saving shows at once).
 */
export function useStashStore(): [StashState, (next: StashState) => void] {
  const [state, setState] = useState(loadStashes);
  const update = useCallback((next: StashState) => setState(saveStashes(next)), []);
  return [state, update];
}

/** "1 thread", "3 threads". */
function threadCount(count: number): string {
  return `${count} thread${count === 1 ? "" : "s"}`;
}

function Notices({ notices }: { notices: readonly string[] }) {
  return notices.map((notice) => (
    <p key={notice} role="status" className="field-hint stash-notice">
      {notice}
    </p>
  ));
}

/**
 * The Pattern tab's stash section: the active stash, a choice among the saved ones, and
 * the manager. `skeins` are the bounds `/limits` gives for one thread.
 */
export function StashSection(props: {
  state: StashState;
  onChange: (next: StashState) => void;
  skeins: SettingLimits;
}) {
  const { state, onChange, skeins } = props;
  const [managing, setManaging] = useState(false);
  const manageButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setManaging(false);
    manageButton.current?.focus();
  };
  return (
    <section aria-label="Stash" className="stash-section">
      <p className="stash-active">{state.active ?? "No stash"}</p>
      {state.stashes.length > 0 && (
        <Segmented
          legend="Active stash"
          showLegend
          options={[
            { value: NO_STASH, label: "No stash" },
            ...state.stashes.map((stash) => ({ value: stash.name, label: stash.name })),
          ]}
          value={state.active ?? NO_STASH}
          onChange={(name) => onChange(setActiveStash(state, name === NO_STASH ? null : name).state)}
        />
      )}
      <Notices notices={state.notices} />
      <button type="button" className="button" ref={manageButton} onClick={() => setManaging(true)}>
        Manage stashes
      </button>
      {/* On the page's body: the section sits in the settings form, and the manager has
          forms of its own. */}
      {managing &&
        createPortal(<StashManager state={state} onChange={onChange} skeins={skeins} onClose={close} />, document.body)}
    </section>
  );
}

type Table = { kind: "loading" } | { kind: "ready"; threads: DmcThread[] } | { kind: "failed"; message: string };

type Copy = { kind: "idle" } | { kind: "copied" } | { kind: "manual"; text: string };

interface Pasted {
  readonly reports: readonly TextReport[];
  readonly notes: readonly string[];
}

/**
 * A dialog to manage the stashes: create, rename, delete and make one active; and, for
 * the stash being edited, its threads and their skeins, a search to add more, and the
 * stash as text to copy or paste. Escape or the close button closes it.
 */
export function StashManager(props: {
  state: StashState;
  onChange: (next: StashState) => void;
  skeins: SettingLimits;
  onClose: () => void;
}) {
  const { state, onChange, skeins, onClose } = props;
  const titleId = useId();
  const bounds = { min: skeins.min, max: skeins.max };
  const [table, setTable] = useState<Table>({ kind: "loading" });
  const [editing, setEditing] = useState<string | null>(state.active);
  const [newName, setNewName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ name: string; text: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [copy, setCopy] = useState<Copy>({ kind: "idle" });
  const [pasting, setPasting] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteMode, setPasteMode] = useState<"set" | "add">("set");
  const [pasted, setPasted] = useState<Pasted | null>(null);

  useEffect(() => {
    let current = true;
    void threadTable().then((result) => {
      if (current) {
        setTable(result.ok ? { kind: "ready", threads: result.threads } : { kind: "failed", message: result.message });
      }
    });
    return () => {
      current = false;
    };
  }, []);

  const stash: Stash | undefined = state.stashes.find((candidate) => candidate.name === editing) ?? state.stashes[0];
  const byCode = new Map(table.kind === "ready" ? table.threads.map((thread) => [thread.code, thread]) : []);

  /** Shows `result`'s state, or its refusal; whether it was done. */
  const apply = (result: StashResult): boolean => {
    setProblem(result.error);
    if (result.error === null) {
      onChange(result.state);
    }
    return result.error === null;
  };

  const editStash = (name: string) => {
    setEditing(name);
    setQuery("");
    setDrafts(new Map());
    setCopy({ kind: "idle" });
    setPasted(null);
  };

  const create = () => {
    const name = newName.trim();
    if (apply(createStash(state, newName))) {
      setNewName("");
      editStash(name);
    }
  };

  const changeSkeins = (code: string, text: string) => {
    if (stash === undefined) return;
    const done = text.trim() !== "" && apply(setSkeins(state, stash.name, code, Number(text), bounds));
    const next = new Map(drafts);
    if (done) {
      next.delete(code);
    } else {
      next.set(code, text);
    }
    setDrafts(next);
  };

  const copyAsText = async (threads: Stash["threads"]) => {
    const text = formatStashText(threads);
    try {
      if (navigator.clipboard === undefined) {
        throw new Error("no clipboard");
      }
      await navigator.clipboard.writeText(text);
      setCopy({ kind: "copied" });
    } catch {
      setCopy({ kind: "manual", text });
    }
  };

  const applyPaste = () => {
    if (stash === undefined || table.kind !== "ready") return;
    const parsed = parseStashText(
      pasteText,
      table.threads.map((thread) => thread.code),
      bounds,
    );
    const result =
      pasteMode === "set"
        ? mergeIntoStash(state, stash.name, parsed.threads)
        : addToStash(state, stash.name, parsed.threads, bounds);
    if (apply(result)) {
      setPasted({ reports: parsed.reports, notes: [...parsed.notes, ...result.notes] });
      setPasteText("");
    }
  };

  const held = new Set(stash?.threads.map((thread) => thread.code) ?? []);
  const found =
    table.kind === "ready"
      ? searchThreads(table.threads, query, "").filter((thread) => !held.has(thread.code))
      : [];

  return (
    <div
      className="picker-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="picker stash-manager"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="picker-header">
          <h2 id={titleId}>Stashes</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <Notices notices={state.notices} />

        <section aria-label="Your stashes" className="picker-section">
          <h3>Your stashes</h3>
          {state.stashes.length === 0 && <p className="picker-note">No stash yet: name one to start.</p>}
          <ul className="stash-list">
            {state.stashes.map((candidate) => (
              <li key={candidate.name} className={candidate === stash ? "stash-row is-editing" : "stash-row"}>
                {renaming?.name === candidate.name ? (
                  <form
                    className="stash-row-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = renaming.text.trim();
                      if (apply(renameStash(state, candidate.name, renaming.text))) {
                        setRenaming(null);
                        editStash(name);
                      }
                    }}
                  >
                    <label className="field">
                      <span className="field-label">{`New name for ${candidate.name}`}</span>
                      <input
                        type="text"
                        value={renaming.text}
                        onChange={(event) => setRenaming({ name: candidate.name, text: event.target.value })}
                      />
                    </label>
                    <button type="submit" className="button">
                      Save name
                    </button>
                    <button type="button" className="button button-quiet" onClick={() => setRenaming(null)}>
                      Cancel
                    </button>
                  </form>
                ) : deleting === candidate.name ? (
                  <div className="stash-row-form" role="group" aria-label={`Delete ${candidate.name}`}>
                    <p>{`Delete "${candidate.name}" and its ${threadCount(candidate.threads.length)}?`}</p>
                    <button
                      type="button"
                      className="button button-danger"
                      onClick={() => {
                        apply(deleteStash(state, candidate.name));
                        setDeleting(null);
                      }}
                    >
                      Delete
                    </button>
                    <button type="button" className="button button-quiet" onClick={() => setDeleting(null)}>
                      Keep it
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="stash-name"
                      aria-pressed={candidate === stash}
                      onClick={() => editStash(candidate.name)}
                    >
                      {candidate.name}
                    </button>
                    <span className="stash-count">{threadCount(candidate.threads.length)}</span>
                    {state.active === candidate.name ? (
                      <span className="stash-badge">Active</span>
                    ) : (
                      <button
                        type="button"
                        className="button button-quiet"
                        aria-label={`Make ${candidate.name} active`}
                        onClick={() => apply(setActiveStash(state, candidate.name))}
                      >
                        Make active
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button-quiet"
                      aria-label={`Rename ${candidate.name}`}
                      onClick={() => {
                        setDeleting(null);
                        setRenaming({ name: candidate.name, text: candidate.name });
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="button button-quiet"
                      aria-label={`Delete ${candidate.name}`}
                      onClick={() => {
                        setRenaming(null);
                        setDeleting(candidate.name);
                      }}
                    >
                      Delete
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
          <form
            className="stash-create"
            onSubmit={(event) => {
              event.preventDefault();
              create();
            }}
          >
            <label className="field">
              <span className="field-label">New stash</span>
              <input type="text" value={newName} onChange={(event) => setNewName(event.target.value)} />
            </label>
            <button type="submit" className="button">
              Create
            </button>
          </form>
          {problem !== null && (
            <p role="alert" className="alert">
              {problem}
            </p>
          )}
        </section>

        {stash !== undefined && (
          <section aria-label={`Threads in ${stash.name}`} className="picker-section">
            <h3>{`Threads in ${stash.name}`}</h3>
            {stash.threads.length === 0 && <p className="picker-note">No thread yet: add some below.</p>}
            <ul className="stash-threads">
              {stash.threads.map((thread) => {
                const known = byCode.get(thread.code);
                return (
                  <li key={thread.code} className="stash-thread">
                    {known !== undefined && <Swatch rgb={known.rgb} />}
                    <span className="thread-choice-code">{thread.code}</span>
                    <span className="thread-choice-name">{known?.name ?? ""}</span>
                    <Stepper
                      label={`Skeins of ${thread.code}`}
                      limits={skeins}
                      value={drafts.get(thread.code) ?? String(thread.skeins)}
                      onChange={(text) => changeSkeins(thread.code, text)}
                    />
                    <button
                      type="button"
                      className="button button-quiet"
                      aria-label={`Remove ${thread.code}`}
                      onClick={() => apply(removeThread(state, stash.name, thread.code))}
                    >
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>

            <label className="field">
              <span className="field-label">Add a thread by code or name</span>
              <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            {table.kind === "failed" && (
              <p role="alert" className="alert">
                {table.message}
              </p>
            )}
            {found.length > 0 && (
              <ul className="thread-list">
                {found.slice(0, SEARCH_LIMIT).map((thread) => (
                  <li key={thread.code}>
                    <button
                      type="button"
                      className="thread-choice"
                      aria-label={`Add ${thread.code} ${thread.name}`}
                      onClick={() => {
                        if (apply(addThread(state, stash.name, thread.code, skeins.default, bounds))) {
                          setQuery("");
                        }
                      }}
                    >
                      <Swatch rgb={thread.rgb} />
                      <span className="thread-choice-code">{thread.code}</span>
                      <span className="thread-choice-name">{thread.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {table.kind === "ready" && query.trim() !== "" && found.length === 0 && (
              <p className="picker-note">No DMC thread to add matches.</p>
            )}
            {found.length > SEARCH_LIMIT && (
              <p className="picker-note">{`${found.length - SEARCH_LIMIT} more: type more of the code or name.`}</p>
            )}

            <div className="stash-actions">
              <button type="button" className="button" onClick={() => void copyAsText(stash.threads)}>
                Copy as text
              </button>
              <button type="button" className="button" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
                Paste codes
              </button>
            </div>
            {copy.kind === "copied" && (
              <p role="status" className="picker-note">
                Copied: keep it wherever you like, and paste it back to fill a stash.
              </p>
            )}
            {copy.kind === "manual" && (
              <label className="field">
                <span className="field-label">The stash as text: select it and copy it</span>
                <textarea readOnly rows={Math.min(8, Math.max(2, stash.threads.length))} value={copy.text} />
              </label>
            )}
            {pasting && (
              <div className="stash-paste">
                <label className="field">
                  <span className="field-label">Codes to paste</span>
                  <textarea
                    rows={4}
                    value={pasteText}
                    placeholder={"310 2\n321\nBlanc x3"}
                    onChange={(event) => setPasteText(event.target.value)}
                  />
                </label>
                <Segmented
                  legend="A thread already in the stash"
                  showLegend
                  options={[
                    { value: "set", label: "Set counts" },
                    { value: "add", label: "Add to counts" },
                  ]}
                  value={pasteMode}
                  onChange={setPasteMode}
                />
                {table.kind !== "ready" && (
                  <p className="picker-note">
                    {table.kind === "loading"
                      ? "Pasting needs the DMC table, still loading."
                      : "Pasting needs the DMC table, which could not be loaded."}
                  </p>
                )}
                <button type="button" className="button" disabled={table.kind !== "ready"} onClick={applyPaste}>
                  Apply
                </button>
              </div>
            )}
            {pasted !== null && (
              <div role="status" className="stash-pasted">
                {pasted.reports.length === 0 && pasted.notes.length === 0 && <p className="picker-note">Every entry was read.</p>}
                {pasted.reports.length > 0 && (
                  <ul className="stash-reports">
                    {pasted.reports.map((report) => (
                      <li key={`${report.line}:${report.text}`}>{`Line ${report.line}, "${report.text}": ${report.message}`}</li>
                    ))}
                  </ul>
                )}
                {pasted.notes.map((note) => (
                  <p key={note} className="picker-note">
                    {note}
                  </p>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
