import { useEffect, useId, useState } from "react";

import {
  getNearestThreads,
  getThreads,
  type DmcThread,
  type NearThread,
  type ThreadsResult,
} from "./api";
import type { Stash } from "./stashes";
import { FabricSwatch, Swatch, type Rgb } from "./swatch";

/** The thread being replaced: the key entry's code, name and colour. */
export interface PickedFrom {
  code: string;
  name: string;
  rgb: Rgb;
}

/** Most search results shown at once; a narrower query finds the rest. */
const SEARCH_LIMIT = 60;

// The DMC table is fetched once per page load, whatever the number of pickers and stash
// editors opened. A failed fetch is forgotten, so the next one asks again.
let table: Promise<ThreadsResult<DmcThread>> | null = null;

/** The DMC table, fetched once per page load. */
export function threadTable(): Promise<ThreadsResult<DmcThread>> {
  if (table === null) {
    const pending = getThreads();
    table = pending;
    void pending.then((result) => {
      if (!result.ok && table === pending) {
        table = null;
      }
    });
  }
  return table;
}

/** Forget the cached table (tests start each case from a fresh page). */
export function clearThreadTable(): void {
  table = null;
}

/**
 * The threads whose code or name contains `query` (case-insensitive): an exact code match
 * first, the rest in table order. Text matching only: nothing is ranked by colour here.
 */
export function searchThreads(
  threads: readonly DmcThread[],
  query: string,
  exclude: string,
): DmcThread[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") {
    return [];
  }
  const matches = threads.filter(
    (thread) =>
      thread.code !== exclude &&
      (thread.code.toLowerCase().includes(wanted) || thread.name.toLowerCase().includes(wanted)),
  );
  const exact = matches.filter((thread) => thread.code.toLowerCase() === wanted);
  return [...exact, ...matches.filter((thread) => !exact.includes(thread))];
}

type Load<T> = { kind: "loading" } | { kind: "ready"; threads: T[] } | { kind: "failed"; message: string };

function fromResult<T>(result: ThreadsResult<T>): Load<T> {
  return result.ok
    ? { kind: "ready", threads: result.threads }
    : { kind: "failed", message: result.message };
}

function Choice(props: {
  thread: DmcThread;
  detail?: string;
  onPick: (thread: DmcThread) => void;
}) {
  const { thread, detail, onPick } = props;
  return (
    <li>
      <button type="button" className="thread-choice" onClick={() => onPick(thread)}>
        <Swatch rgb={thread.rgb} />
        <span className="thread-choice-code">{thread.code}</span>
        <span className="thread-choice-name">{thread.name}</span>
        {detail !== undefined && <span className="thread-choice-detail">{detail}</span>}
      </button>
    </li>
  );
}

/**
 * A dialog to choose a thread. With `from`, what replaces it: bare fabric (the thread
 * removed), the active `stash`'s threads, its nearest threads, as the API ranks them, then
 * a search by code or name over the whole table; `onPick` gets the thread chosen, or
 * `null` for bare fabric. With `paint`, the thread to paint with: those threads (the
 * pattern's) first, then the stash's others, then the search; no bare fabric (the eraser
 * is its own tool). The thread replaced is never offered.
 */
export function ThreadPicker(
  props: {
    onPick: (thread: DmcThread | null) => void;
    onClose: () => void;
    /** The active stash: its threads are offered before the rest. */
    stash?: Stash | null;
  } & ({ from: PickedFrom; paint?: undefined } | { from?: undefined; paint: readonly DmcThread[] }),
) {
  const { from, paint, stash, onPick, onClose } = props;
  const titleId = useId();
  const [nearest, setNearest] = useState<Load<NearThread>>({ kind: "loading" });
  const [all, setAll] = useState<Load<DmcThread>>({ kind: "loading" });
  const [query, setQuery] = useState("");

  const fromCode = from?.code;
  useEffect(() => {
    let current = true;
    if (fromCode !== undefined) {
      void getNearestThreads(fromCode).then((result) => {
        if (current) {
          setNearest(fromResult(result));
        }
      });
    }
    void threadTable().then((result) => {
      if (current) {
        setAll(fromResult(result));
      }
    });
    return () => {
      current = false;
    };
  }, [fromCode]);

  const found = all.kind === "ready" ? searchThreads(all.threads, query, fromCode ?? "") : [];
  const title = from === undefined ? "Paint with" : `Replace DMC ${from.code} ${from.name}`;
  const listed = new Set(paint?.map((thread) => thread.code) ?? [from?.code]);
  const byCode = new Map(all.kind === "ready" ? all.threads.map((thread) => [thread.code, thread]) : []);
  const stashThreads = (stash?.threads ?? []).flatMap(({ code }) => {
    const thread = byCode.get(code);
    return thread === undefined || listed.has(code) ? [] : [thread];
  });
  const stashSection = stash != null && (
    <section aria-label={`In stash ${stash.name}`} className="picker-section">
      <h3>{`In stash ${stash.name}`}</h3>
      {all.kind === "loading" && <p className="picker-note">Loading...</p>}
      {all.kind === "ready" && stashThreads.length === 0 && (
        <p className="picker-note">No other thread in this stash.</p>
      )}
      {stashThreads.length > 0 && (
        <ul className="thread-list">
          {stashThreads.map((thread) => (
            <Choice key={thread.code} thread={thread} onPick={onPick} />
          ))}
        </ul>
      )}
    </section>
  );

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
        className="picker"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="picker-header">
          {from !== undefined && <Swatch rgb={from.rgb} />}
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        {paint !== undefined && (
          <section aria-label="In the pattern" className="picker-section">
            <h3>In the pattern</h3>
            <ul className="thread-list">
              {paint.map((thread) => (
                <Choice key={thread.code} thread={thread} onPick={onPick} />
              ))}
            </ul>
          </section>
        )}
        {paint !== undefined && stashSection}

        {from !== undefined && (
          <section aria-label="Remove" className="picker-section">
            <button type="button" className="thread-choice" onClick={() => onPick(null)}>
              <FabricSwatch />
              <span className="thread-choice-code">Remove</span>
              <span className="thread-choice-name">Leave bare fabric where it was</span>
            </button>
          </section>
        )}
        {from !== undefined && stashSection}

        {from !== undefined && (
          <section aria-label="Nearest threads" className="picker-section">
            <h3>Nearest threads</h3>
            {nearest.kind === "loading" && <p className="picker-note">Loading...</p>}
            {nearest.kind === "failed" && <p className="alert">{nearest.message}</p>}
            {nearest.kind === "ready" && (
              <ul className="thread-list">
                {nearest.threads
                  .filter((thread) => thread.code !== from.code)
                  .map((thread) => (
                    <Choice
                      key={thread.code}
                      thread={thread}
                      detail={`ΔE ${thread.distance.toFixed(1)}`}
                      onPick={onPick}
                    />
                  ))}
              </ul>
            )}
          </section>
        )}

        <section aria-label="All threads" className="picker-section">
          <label className="field">
            <span className="field-label">Search by code or name</span>
            {/* The search is where the user starts typing once the dialog opens. */}
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus */}
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {all.kind === "failed" && <p className="alert">{all.message}</p>}
          {found.length > 0 && (
            <ul className="thread-list">
              {found.slice(0, SEARCH_LIMIT).map((thread) => (
                <Choice key={thread.code} thread={thread} onPick={onPick} />
              ))}
            </ul>
          )}
          {all.kind === "ready" && query.trim() !== "" && found.length === 0 && (
            <p className="picker-note">No DMC thread matches.</p>
          )}
          {found.length > SEARCH_LIMIT && (
            <p className="picker-note">{`${found.length - SEARCH_LIMIT} more: type more of the code or name.`}</p>
          )}
        </section>
      </div>
    </div>
  );
}
