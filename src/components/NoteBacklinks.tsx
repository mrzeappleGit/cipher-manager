import { useRef } from "react";
import { formatDate, formatDay, formatRelative } from "../lib/format";
import { Announce, Loading, Notice } from "./ui";

export type BacklinkRow = { rel: string; snippet: string };
export type NoteBacklinksProps = {
  rows: BacklinkRow[];
  loading: boolean;
  error: boolean;
  partial: boolean;
  /** When a note was last changed, where the list of notes says so. */
  changed?: (rel: string) => string | null | undefined;
  onOpen: (rel: string) => void;
  onRetry: () => void;
};

const SNIPPET_MAX = 160;
const DAY = /(^|[\s_-])(\d{4}-\d{2}-\d{2})(?=$|[\s_-])/;

/**
 * What a note is called where you read about it, its folder ("" at the vault root), and the day in its file name.
 * "output\people\sam-rivera.md" is Sam Rivera, "2026-12-22-brief.md" the morning brief of Dec 22. A name written with spaces or capitals stays as it is.
 */
export function noteLabel(rel: string): { name: string; folder: string; day?: string } {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  const file = parts.pop() ?? rel;
  const folder = parts.join("/");
  const stem = file.replace(/\.md$/i, "") || file;
  const day = DAY.exec(stem)?.[2];
  let name = (day ? stem.replace(DAY, " ") : stem).replace(/^[\s_-]+|[\s_-]+$/g, "");
  if (!name) return { name: formatDay(day!), folder, day };
  if (/^[A-Z\d_-]+$/.test(name) && /[A-Z]{3}/.test(name)) return { name: file, folder, day }; // CLAUDE.md
  if (/^(morning[\s_-])?brief$/i.test(name)) return { name: day ? `Morning brief, ${formatDate(day)}` : "Morning brief", folder, day };
  if (!stem.includes(" ")) name = name.replace(/[\s_-]+/g, " ");
  if (name === name.toLowerCase()) name = name.replace(/(^|\/)people$/.test(folder) ? /(^| )\p{L}/gu : /^\p{L}/u, (c) => c.toUpperCase());
  return { name, folder, day };
}

/** The line as the reader shows it: without the mark in front, bold and code marks, and links to notes by their words. Every second part is such a link. */
function shortSnippet(text: string) {
  const flat = text.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "\u0001$1\u0001").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().replace(/^(?:[-*+>]|#{1,6}) /, "");
  return (flat.length > SNIPPET_MAX ? flat.slice(0, SNIPPET_MAX - 1).trimEnd() + "…" : flat).split("\u0001");
}

/** The notes that link to the open one, each with the line that does. */
export function NoteBacklinks({ rows, loading, error, partial, changed, onOpen, onRetry }: NoteBacklinksProps) {
  const section = useRef<HTMLElement>(null);
  const done = !loading && !error;
  const count = `${rows.length}${partial ? "+" : ""} ${rows.length === 1 && !partial ? "note" : "notes"}`;
  // The link goes away with its message, so the focus moves to the group.
  const tryAgain = <button type="button" className="link" onClick={() => { section.current?.focus(); onRetry(); }}>Try again</button>;

  return (
    <section ref={section} tabIndex={-1} aria-label="Linked from" aria-busy={loading} className="outline-0">
      <h2>Linked from{done && rows.length > 0 && ` ${count}`}</h2>
      <Announce>{done && (rows.length > 0 ? `Linked from ${count}` : "No links to this note")}{done && partial && ", some notes couldn't be read"}</Announce>
      {loading && <Loading label="Looking for notes that link here…" />}
      {!loading && error && <Notice tone="bad" className="mt-2">Couldn't look for notes that link here. {tryAgain}</Notice>}
      {done && partial && <Notice tone="warn" className="mt-2">Some notes couldn't be read, so links from them may be missing. {tryAgain}</Notice>}
      {done && rows.length === 0 && <p className="py-1 text-muted">{partial ? "No links found in the notes that could be read." : "No notes link here."}</p>}
      {done && rows.length > 0 && (
        <ul>
          {rows.map((row) => {
            const { name, folder } = noteLabel(row.rel);
            const when = changed?.(row.rel);
            return (
              <li key={row.rel}>
                <button type="button" className="from" title={row.rel} onClick={() => onOpen(row.rel)}>
                  <b>{name}</b>
                  <small>{[folder || "Vault root", when && formatRelative(when)].filter(Boolean).join(", ")}</small>
                  {row.snippet && <span>{shortSnippet(row.snippet).map((part, i) => (i % 2 ? <em key={i}>{part}</em> : part))}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
