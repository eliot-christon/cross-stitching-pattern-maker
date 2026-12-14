import { useState, type ReactNode } from "react";

import type { KeyEntry, Pattern } from "./pattern";
import { PatternViewer, type ViewerEditing, type ViewerShows } from "./PatternViewer";
import { formatStashText } from "./stashText";
import { Swatch } from "./swatch";

/** The key's columns after the swatch, as their headers read. */
const COLUMNS = ["Symbol", "Code", "Name", "Stitches", "Skeins"] as const;

/** "1 thread", "4 threads". */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** What the stash sent covers of an entry, from the API's `owned` and `to_buy`. */
function stashBadge(entry: KeyEntry): { text: string; kind: "held" | "short" | "buy" } {
  if (entry.to_buy === 0) {
    return { text: "In stash", kind: "held" };
  }
  return entry.owned > 0
    ? { text: `Short by ${entry.to_buy}`, kind: "short" }
    : { text: `Buy ${entry.to_buy}`, kind: "buy" };
}

type Copy = { kind: "idle" } | { kind: "copied"; text: string } | { kind: "manual"; text: string };

/**
 * The shopping list's line, from the API's `shopping`, and a button copying the entries to
 * buy as a stash's text (one `code to_buy` line each, in key order).
 */
function ShoppingList({ pattern }: { pattern: Pattern }) {
  const { threads, skeins } = pattern.shopping;
  const [copy, setCopy] = useState<Copy>({ kind: "idle" });
  const text = formatStashText(
    pattern.key.filter((entry) => entry.to_buy > 0).map((entry) => ({ code: entry.code, skeins: entry.to_buy })),
  );
  const copyList = async () => {
    try {
      if (navigator.clipboard === undefined) {
        throw new Error("no clipboard");
      }
      await navigator.clipboard.writeText(text);
      setCopy({ kind: "copied", text });
    } catch {
      setCopy({ kind: "manual", text });
    }
  };
  return (
    <div className="shopping">
      <p className="shopping-line">
        {threads === 0
          ? "Shopping list: nothing to buy"
          : `Shopping list: ${counted(threads, "thread")}, ${counted(skeins, "skein")}`}
      </p>
      {threads > 0 && (
        <button type="button" className="button" onClick={() => void copyList()}>
          Copy shopping list
        </button>
      )}
      {/* A copy of an earlier list says nothing about this one. */}
      {copy.kind === "copied" && copy.text === text && (
        <p role="status" className="field-hint">
          Copied: paste it into a stash with "Add to counts" once bought.
        </p>
      )}
      {copy.kind === "manual" && copy.text === text && (
        <label className="field">
          <span className="field-label">The shopping list as text: select it and copy it</span>
          <textarea readOnly rows={Math.min(8, Math.max(2, threads))} value={text} />
        </label>
      )}
    </div>
  );
}

export function PatternPreview(props: {
  pattern: Pattern;
  /** Called with a key entry the user chose to replace, by click or Enter. */
  onReplace?: (entry: KeyEntry) => void;
  /** The PDF view the viewer offers behind its Pattern / PDF switch. */
  pdfView?: ReactNode;
  onShowChange?: (shows: ViewerShows) => void;
  /** The fabric's colour, for bare cells in the viewer. */
  fabric?: string;
  /** The viewer's edit tools; none, it only views. */
  editing?: ViewerEditing;
  /** The pattern was converted with a stash: each entry says what it covers, and what to buy. */
  marked?: boolean;
}) {
  const { pattern, onReplace, pdfView, onShowChange, fabric, editing, marked = false } = props;
  const { width, height, finished_size: size } = pattern;

  return (
    <section className="preview">
      <PatternViewer
        pattern={pattern}
        pdfView={pdfView}
        onShowChange={onShowChange}
        fabric={fabric}
        editing={editing}
      />

      <dl className="summary">
        <div>
          <dt>Size</dt>
          <dd>{`${width} x ${height} stitches`}</dd>
        </div>
        <div>
          <dt>Fabric</dt>
          <dd>{`${pattern.fabric_count} count`}</dd>
        </div>
        <div>
          <dt>Stitches</dt>
          <dd>{`${pattern.total_stitches} stitches in total`}</dd>
        </div>
        <div>
          <dt>Isolated stitches</dt>
          <dd>{`${pattern.isolated_stitches.before} before cleanup`}</dd>
          <dd>{`${pattern.isolated_stitches.after} after cleanup`}</dd>
        </div>
        <div>
          <dt>Finished size</dt>
          <dd>{`${size.width_in.toFixed(1)} x ${size.height_in.toFixed(1)} in`}</dd>
          <dd>{`${size.width_cm.toFixed(1)} x ${size.height_cm.toFixed(1)} cm`}</dd>
        </div>
      </dl>

      {marked && <ShoppingList pattern={pattern} />}

      {/* Explicit roles: below 800 px the rows are laid out as cards, and some browsers
          drop a table's semantics when CSS changes its display. */}
      <table className="key" role="table">
        <caption>Thread key</caption>
        <thead>
          <tr role="row">
            <td role="cell" />
            {COLUMNS.map((column) => (
              <th key={column} scope="col" role="columnheader">
                {column}
              </th>
            ))}
            {marked && (
              <th scope="col" role="columnheader">
                Stash
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {pattern.key.map((entry) => (
            <tr
              key={entry.code}
              role="row"
              className={onReplace === undefined ? "key-entry" : "key-entry key-entry-pick"}
              tabIndex={onReplace === undefined ? undefined : 0}
              title={onReplace === undefined ? undefined : `Replace ${entry.code} ${entry.name}`}
              onClick={onReplace === undefined ? undefined : () => onReplace(entry)}
              onKeyDown={
                onReplace === undefined
                  ? undefined
                  : (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onReplace(entry);
                      }
                    }
              }
            >
              <td role="cell" className="key-swatch">
                <Swatch rgb={entry.rgb} />
              </td>
              <td role="cell" className="key-symbol">
                {entry.symbol}
              </td>
              <td role="cell" className="key-code">
                {entry.code}
              </td>
              <td role="cell" className="key-name">
                {entry.name}
              </td>
              <td role="cell" className="key-count" data-label="Stitches">
                {String(entry.stitches)}
              </td>
              <td role="cell" className="key-count" data-label="Skeins">
                {String(entry.skeins)}
              </td>
              {marked && (
                <td role="cell" className="key-stash" data-label="Stash">
                  <span className={`key-stash-badge is-${stashBadge(entry).kind}`}>{stashBadge(entry).text}</span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
