import { useEffect, useRef, type ReactNode } from "react";
import { api, isSnapshot } from "../api";
import { formatBytes, formatDate, formatDateTime } from "../lib/format";
import { isPhone, useWindowSize } from "../lib/frame";
import { listedNote } from "../lib/sourceLinks";
import { withToast } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import type { DocFile } from "../types";
import { Markdown, noteParts } from "./Markdown";
import { NoteBacklinks, noteLabel } from "./NoteBacklinks";
import { SpeakButton } from "./SpeakButton";
import { ErrorState, Loading, Modal } from "./ui";

/** A file, with the folder it is listed under if that is a folder of notes, or a text without a file. */
export type ReaderEntry = { doc: DocFile; root?: string } | { name: string; text: string; about: string };

export const reveal = (doc: DocFile) => withToast(api.revealPath(doc.path), { error: "Couldn't show the file" });

/** Obsidian doesn't know the \\?\ that Windows can put in front of a full path. */
export const openInObsidian = (doc: DocFile) =>
  withToast(api.openUrl("obsidian://open?path=" + encodeURIComponent(doc.path.replace(/^\\\\\?\\/, ""))), { error: "Couldn't open Obsidian" });

const slashes = (name: string) => name.replaceAll("\\", "/");

function Incoming({ root, rel, files, onOpen }: { root: string; rel: string; files: DocFile[]; onOpen: (rel: string) => void }) {
  const { data, error, loading, reload } = useAsync(() => api.vaultBacklinks(root, rel), [root, rel]);
  const changed = (from: string) => files.find((f) => slashes(f.name) === slashes(from))?.modified;
  return <NoteBacklinks rows={data?.rows ?? []} partial={!!data?.partial} loading={loading} error={!!error} changed={changed} onRetry={reload} onOpen={onOpen} />;
}

/** What is open: its title, the line under it, its text, and `beside` what belongs to it. It stands beside the list, on a phone it lies over the page. */
export function Opened({ title, meta, beside, focus, onClose, children }: { title: string; meta?: ReactNode; beside?: ReactNode; focus?: boolean; onClose: () => void; children: ReactNode }) {
  const phone = isPhone(useWindowSize());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (phone) return (
    <Modal open title={title} size="lg" onClose={onClose}>
      <div className="note-open">{meta && <div className="meta">{meta}</div>}{children}</div>
      {beside && <div className="note-links">{beside}</div>}
    </Modal>
  );
  return (
    <>
      <i className="note-wall" aria-hidden="true" />
      <div className="note-part">
        <article className="note-open" aria-label={title}>
          <h2 ref={heading} tabIndex={-1}>{title}</h2>
          {meta && <div className="meta">{meta}</div>}
          {children}
        </article>
        {beside && <><i className="note-wall" aria-hidden="true" /><div className="note-links">{beside}</div></>}
      </div>
    </>
  );
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();

/** The text without a first heading that only says the title again. */
function withoutTitle(body: string, title: string) {
  const first = /^\s*#\s+(.+)(?:\n|$)/.exec(body);
  return first && plain(first[1]) && plain(title).startsWith(plain(first[1])) ? body.slice(first[0].length) : body;
}

interface ReaderProps {
  entry: ReaderEntry;
  /** A note that was reached over a link in `entry`, by its name in the same folder. */
  rel?: string;
  /** The notes that are listed, for when they were last changed. */
  files: DocFile[];
  focus?: boolean;
  onOpen: (rel: string) => void;
  onBack?: () => void;
  onClose: () => void;
}

/** One text, with the notes that link to it. The parent draws it anew for another one, so it starts at its top. */
export function DocumentReader({ entry, rel, files, focus, onOpen, onBack, onClose }: ReaderProps) {
  const file = "doc" in entry ? entry : null;
  const root = file?.root;
  const live = !isSnapshot();
  const body = useRef<HTMLDivElement>(null);

  const { data, error, reload } = useAsync(async () => {
    if (!file) return null;
    // A backlink is a relative label. Only the current index supplies the read path.
    const doc = rel && root ? listedNote(await api.listVault(root), rel) : file.doc;
    if (!doc) throw new Error("It isn't in the folder any more.");
    return { doc, content: root !== undefined ? await api.readVaultFile(root, doc.path) : await api.readDocument(doc.path) };
  }, [rel, root]);
  const doc = data?.doc ?? (rel ? undefined : file?.doc);
  const content = "text" in entry ? entry.text : data?.content;
  const { fields, body: text } = noteParts(content ?? "");
  const label = noteLabel(rel ?? file?.doc.name ?? "");
  const title = "text" in entry ? entry.name : /^title:\s*(["']?)(.+?)\1\s*$/m.exec(fields)?.[2] ?? label.name;

  return (
    <Opened
      title={title}
      focus={focus}
      onClose={onClose}
      // Its room is there from the start, so the text doesn't move when it comes.
      beside={root && live && (data ? <Incoming root={root} rel={data.doc.name} files={files} onOpen={onOpen} /> : <></>)}
      meta={
        <>
          {onBack && <button type="button" className="link" onClick={onBack}>Back to previous note</button>}
          <span title={doc && `${doc.name}, changed ${formatDateTime(doc.modified)}`}>
            {"text" in entry ? entry.about : [(label.day ?? doc?.modified) && formatDate(label.day ?? doc?.modified), label.folder, doc && formatBytes(doc.sizeBytes)].filter(Boolean).join(", ")}
          </span>
          <span className="does">
            {content && <SpeakButton id={`doc:${doc?.name ?? title}`} text={text} label="Read aloud" outlined />}
            {doc && live && (
              <>
                {root && <button type="button" className="link" onClick={() => openInObsidian(doc)}>Open in Obsidian</button>}
                <button type="button" className="link" onClick={() => reveal(doc)}>Show in folder</button>
              </>
            )}
          </span>
        </>
      }
    >
      <div ref={body} role="region" aria-label="Document text" tabIndex={0} className="text">
        {error ? (
          // The button goes away with the message, so the focus moves to the text that takes its place.
          <ErrorState message={`Couldn't open this document. ${error}`} onRetry={() => { body.current?.focus(); reload(); }} />
        ) : content === undefined ? (
          <Loading label="Reading…" />
        ) : content.trim() ? (
          <>
            <Markdown text={withoutTitle(text, title)} />
            {/* The note's own fields: for whoever keeps them, not for reading. */}
            {fields && <p className="fields selectable">{fields}</p>}
          </>
        ) : (
          <p className="text-muted">This file is empty.</p>
        )}
      </div>
    </Opened>
  );
}
