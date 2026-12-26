// The one result row of Search and Recall history: what it is, then the passage that matched.

import { Link } from "react-router-dom";
import { formatRelative } from "../lib/format";
import { sessionLink } from "../lib/sourceLinks";
import type { SearchResult } from "../types";

/** `text` cut wherever one of `terms` stands in it, in any case. Every second part is a hit. */
export function cutAtHits(text: string, terms: string[]): string[] {
  const found = terms
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  return found.length ? text.split(new RegExp(`(${found.join("|")})`, "gi")) : [text];
}

interface RowProps {
  title: string;
  about: string;
  passage: string;
  terms: string[];
  /** The number the answer cites it by. */
  number?: number;
}

function Row({ title, about, passage, terms, number }: RowProps) {
  return (
    <>
      {number && <span className="w-5 flex-none text-muted">{number}</span>}
      <span className="grid min-w-0 flex-1 gap-x-8 gap-y-1 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <b className="line-clamp-2" title={title}>{title}</b>
          <span className="text-muted">{about}</span>
        </span>
        <span className="max-w-[60ch] text-muted [overflow-wrap:anywhere]">
          {cutAtHits(passage, terms).map((part, i) => (i % 2 ? <b key={i} className="text-text">{part}</b> : part))}
        </span>
      </span>
    </>
  );
}

const ROW = "row items-start py-2.5";

/** A passage from a session. Opens the session, at the message when it is known. */
export function SessionResult({ hit, ...row }: { hit: SearchResult; terms: string[]; number?: number }) {
  const who = hit.chunkKind === "intent" ? "what you asked for" : hit.chunkKind === "outcome" ? "how it ended" : hit.role === "user" ? "your message" : "a reply";
  return (
    <Link to={sessionLink(hit)} className={ROW}>
      <Row
        {...row}
        title={hit.sessionTitle || "Untitled session"}
        about={[hit.projectName, who, hit.timestamp && formatRelative(hit.timestamp)].filter(Boolean).join(", ")}
        passage={hit.snippet}
      />
    </Link>
  );
}

/** A passage from a note. */
export function NoteResult({ onOpen, ...row }: RowProps & { onOpen: () => void }) {
  return (
    <button type="button" className={ROW} onClick={onOpen}>
      <Row {...row} />
    </button>
  );
}
