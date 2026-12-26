import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, isSnapshot } from "../api";
import { DocumentReader, openInObsidian, Opened, reveal, type ReaderEntry } from "../components/DocumentReader";
import { Page } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { noteLabel } from "../components/NoteBacklinks";
import { Button, cn, EmptyState, ErrorState, Loading, Menu, Notice, Press, Spinner, Status } from "../components/ui";
import { lineDiff } from "../lib/diff";
import { formatDate, formatDay, formatRelative } from "../lib/format";
import { isPhone, useWindowSize } from "../lib/frame";
import { setNoteCount } from "../lib/noteCount";
import { useSettings } from "../lib/settings";
import { listedNote, noteLink, noteScope, sessionLink } from "../lib/sourceLinks";
import { messageOf, notify } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import type { DocFile, DoctorReport, InboxProposal, InboxSource } from "../types";

const SUMMARY_PREFIX = "cipher-manager.summary.";

const slashes = (name: string) => name.replaceAll("\\", "/");

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** What the list shows. The notes are there unless one of the links in the title row has put something else in their place. */
const PARTS = [["briefs", "Morning briefs"], ["summaries", "Daily summaries"], ["files", "Claude's files"]] as const;
type Part = "notes" | (typeof PARTS)[number][0];

/** What was opened: a text, a proposal of the inbox by its id, or the vault check-up. */
type Open = ReaderEntry | { proposal: string } | "check";

export default function DocumentsPage() {
  const settings = useSettings();
  const vaultDir = settings.vaultDir.trim();
  const notesDir = settings.notesDir.trim() || vaultDir;
  return <Library key={JSON.stringify([vaultDir, notesDir])} vaultDir={vaultDir} notesDir={notesDir} />;
}

function Library({ vaultDir, notesDir }: { vaultDir: string; notesDir: string }) {
  const phone = isPhone(useWindowSize());
  const { data, error, loading, reload } = useAsync(() => api.getDocuments(), []);
  const [part, setPart] = useState<Part>("notes");
  const [open, setOpen] = useState<Open | null>(null);

  const summaries = useMemo(() => {
    const out: { day: string; text: string }[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(SUMMARY_PREFIX)) {
          out.push({ day: k.slice(SUMMARY_PREFIX.length), text: localStorage.getItem(k) || "" });
        }
      }
    } catch {
      /* ignore */
    }
    out.sort((a, b) => b.day.localeCompare(a.day));
    return out;
  }, []);

  const vault = useAsync<DocFile[]>(
    () => (vaultDir || isSnapshot() ? api.listVault(vaultDir) : Promise.resolve([])),
    [vaultDir]
  );
  useEffect(() => setNoteCount(vault.data?.length), [vault.data]);

  // Morning briefs, newest first by the day in their name: vault output/briefs
  // (where the skill writes now) merged with legacy ~/.claude/plans brief-*.md.
  const briefs = useMemo(() => {
    const isBrief = (d: DocFile) =>
      slashes(d.name.toLowerCase()).includes("output/briefs/") ||
      d.name.toLowerCase().startsWith("brief-");
    const day = (d: DocFile) => noteLabel(d.name).day ?? "";
    return [...(vault.data ?? []), ...(data?.plans ?? [])]
      .filter(isBrief)
      .sort((a, b) => day(b).localeCompare(day(a)));
  }, [data, vault.data]);

  const plans = (data?.plans ?? []).filter((d) => !d.name.toLowerCase().startsWith("brief-"));
  // Files come newest first, so a project's first one says when it was last written to.
  const memory = useMemo(
    () => [...(data?.memory ?? [])].sort((a, b) => (b.docs[0]?.modified ?? "").localeCompare(a.docs[0]?.modified ?? "")),
    [data]
  );

  const [params, setParams] = useSearchParams();
  const requested = params.has("file") || params.has("rel");

  // Notes that were reached over links from the open one. Another address or another choice starts afresh.
  const [trail, setTrail] = useState<string[]>([]);
  const address = requested ? params.toString() : "";
  const [seen, setSeen] = useState(address);
  if (address !== seen) { setSeen(address); setTrail([]); }

  const show = useCallback((next: Open | null) => {
    setOpen(next);
    setTrail([]);
    if (requested) setParams({}, { replace: true });
  }, [requested, setParams]);
  // Vault notes are read below the vault folder, everything else below ~/.claude.
  const entryOf = useCallback((doc: DocFile): ReaderEntry => (doc.kind === "vault" ? { doc, root: vaultDir } : { doc }), [vaultDir]);
  const openDoc = useCallback((doc: DocFile) => show(entryOf(doc)), [show, entryOf]);

  // Deep link (#/documents?open=brief) from job notifications: open the newest brief.
  useEffect(() => {
    // Both lists count: an old brief can lie in ~/.claude, and that one is read faster.
    if (params.get("open") === "brief" && !loading && !vault.loading && briefs.length > 0) {
      openDoc(briefs[0]);
      setParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, briefs, loading, vault.loading]);

  // A document named in the address. Only a listed one opens; the existing backend containment still applies.
  const kind = params.get("kind");
  const root = kind === "notes" ? notesDir : vaultDir;
  const isNote = kind === "notes" || kind === "vault";
  const validRoot = !!root && params.get("scope") === noteScope(root);
  const wider = requested && kind === "notes" && root !== vaultDir && validRoot && !isSnapshot();
  const recall = useAsync(() => (wider ? api.listVault(root) : Promise.resolve([])), [wider, root]);
  const index = wider ? recall : vault;
  let linked: ReaderEntry | null = null;
  if (requested && isNote) {
    const files = index.data ?? [];
    const doc = params.has("rel")
      ? validRoot && (!isSnapshot() || root === vaultDir) && listedNote(files, params.get("rel")!)
      : kind === "vault" && files.find((f) => f.kind === "vault" && f.path === params.get("file"));
    if (doc) linked = { doc, root };
  } else if (requested && data) {
    const doc = [...data.plans, ...data.memory.flatMap((g) => g.docs)].find((f) => f.path === params.get("file"));
    if (doc) linked = { doc };
  }

  const inbox = useInbox(vaultDir);
  const check = useVaultCheck(vaultDir);

  // Beside the list there is always something open: what was chosen, or else the newest brief. A phone shows the list first.
  const proposal = open && typeof open === "object" && "proposal" in open ? inbox.pending.find((p) => p.id === open.proposal) : undefined;
  const chosen = open && typeof open === "object" && !("proposal" in open) ? open : null;
  const newest = !phone && !loading && !vault.loading && briefs[0] ? entryOf(briefs[0]) : null;
  const entry = requested ? linked : open === "check" || proposal ? null : chosen ?? newest;
  const rel = trail.at(-1);
  const files = index.data ?? [];
  const openPath = entry && "doc" in entry ? (rel ? files.find((f) => slashes(f.name) === slashes(rel))?.path : entry.doc.path) : undefined;
  const openText = entry && "text" in entry ? entry.name : undefined;

  const missing = requested && !linked && (
    <Missing looking={isNote ? index.loading : loading} onRetry={isNote ? index.reload : reload} onDismiss={() => show(null)} />
  );

  // What had the focus can be gone: the link on another page that led here, a notice that was dismissed, a proposal that was decided.
  const list = useRef<HTMLDivElement>(null);
  // Each list opens where you left it.
  const places = useRef<Partial<Record<Part, number>>>({});
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = places.current[part] ?? 0; }, [part]);
  const was = useRef({ requested, busy: inbox.busy });
  useEffect(() => {
    const before = was.current;
    was.current = { requested, busy: inbox.busy };
    if (((before.requested && !requested) || (before.busy && !inbox.busy)) && document.activeElement === document.body) list.current?.focus({ preventScroll: true });
  }, [requested, inbox.busy]);

  const row = { openPath, onOpen: openDoc, menus: phone };

  return (
    <Page
      title="Knowledge"
      fixed={!phone}
      actions={
        <div className="notes-links">
          {PARTS.map(([id, name]) => (
            <button key={id} type="button" className="link" aria-pressed={part === id} onClick={() => setPart(part === id ? "notes" : id)}>{name}</button>
          ))}
          {vaultDir && (
            <>
              <Press type="button" className="link" title="Compare the folders CLAUDE.md names with the ones that are there" aria-current={!requested && open === "check" || undefined} disabled={check.busy} onClick={() => { show("check"); void check.run(); }}>
                {check.busy ? "Checking…" : "Check routing"}
              </Press>
              <SyncButton dir={vaultDir} />
            </>
          )}
        </div>
      }
    >
      {phone && missing}
      <div
        className="knowledge"
        onKeyDown={(e) => {
          // Out of the note, back to where it stands in the list.
          if (e.key === "Escape" && (e.target as Element).closest(".note-open, .note-links")) (list.current?.querySelector<HTMLElement>("[aria-current=true]") ?? list.current)?.focus();
        }}
      >
        <div ref={list} tabIndex={-1} className="notes-list" role="region" aria-label="Notes" onScroll={(e) => { places.current[part] = e.currentTarget.scrollTop; }}>
          <div hidden={part !== "notes"}>
            <Inbox inbox={inbox} openId={requested ? undefined : proposal?.id} onOpen={(id) => show({ proposal: id })} />
            {vaultDir || isSnapshot() ? (
              <Vault dir={vaultDir} vault={vault} {...row} />
            ) : (
              <EmptyState title="No vault folder is set.">
                <Link to="/settings?tab=knowledge" className="btn">Choose a vault folder</Link>
              </EmptyState>
            )}
          </div>
          {part !== "notes" && (
            <>
              <div className="notes-head">
                <h2>{PARTS.find(([id]) => id === part)![1]}</h2>
                <button type="button" className="link" onClick={() => { list.current?.focus({ preventScroll: true }); setPart("notes"); }}>All notes</button>
              </div>
              {part === "summaries" ? (
                <>
                  <p className="hint">{summaries.length ? "Kept on this device." : "No daily summaries on this device yet. They are written on the page Daily recaps."}</p>
                  <List items={summaries} noun="summaries">
                    {(s) => {
                      const name = `Summary of ${formatDay(s.day)}`;
                      return <Row key={s.day} name={formatDay(s.day)} about={s.text} open={openText === name} onClick={() => show({ name, text: s.text, about: "kept on this device" })} />;
                    }}
                  </List>
                </>
              ) : loading || (part === "briefs" && vault.loading) ? (
                <Loading label="Finding documents…" />
              ) : (
                <>
                  {error && <ErrorState message={error} onRetry={reload} />}
                  {part === "briefs" ? (
                    <>
                      {vault.error && <ErrorState message={vault.error} onRetry={vault.reload} />}
                      {!briefs.length && !error && !vault.error && <p className="hint">No morning briefs yet.</p>}
                      <List items={briefs} noun="briefs">{(d) => <NoteRow key={d.path} doc={d} {...row} />}</List>
                    </>
                  ) : !plans.length && !memory.length ? (
                    !error && <EmptyState title="No documents yet." hint="Plans and project memory will show up here as Claude writes them." />
                  ) : (
                    <>
                      <p className="hint">From ~/.claude</p>
                      {plans.length > 0 && <h3>Plans</h3>}
                      <List items={plans} noun="plans">{(d) => <NoteRow key={d.path} doc={d} {...row} />}</List>
                      {memory.length > 0 && <h3>Project memory</h3>}
                      <List items={memory} noun="projects">
                        {(g) => (
                          <li key={g.docs[0]?.path ?? g.title} className="folder">
                            <details>
                              <summary><b>{g.title}</b> <span>{count(g.docs.length, "note")}, {formatRelative(g.docs[0]?.modified)}</span></summary>
                              <ul>{g.docs.map((d) => <NoteRow key={d.path} doc={d} {...row} />)}</ul>
                            </details>
                          </li>
                        )}
                      </List>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {entry ? (
          <DocumentReader
            key={`${requested ? address : "doc" in entry ? entry.doc.path : entry.name} ${rel ?? ""} ${requested || !!chosen}`}
            entry={entry}
            rel={rel}
            files={files}
            focus={requested || !!chosen}
            onOpen={(next) => setTrail((prev) => [...prev.slice(-49), next])}
            onBack={rel ? () => setTrail((prev) => prev.slice(0, -1)) : undefined}
            onClose={() => show(null)}
          />
        ) : requested ? (
          !phone && <NoteSpace>{missing}</NoteSpace>
        ) : open === "check" ? (
          <VaultCheck check={check} onClose={() => show(null)} />
        ) : proposal ? (
          <Proposal key={proposal.id} p={proposal} inbox={inbox} vaultDir={vaultDir} onClose={() => show(null)} />
        ) : (
          !phone && <NoteSpace>{!loading && !vault.loading && <p className="text-muted">{!error && !vault.error && "No morning brief yet. "}A note you choose in the list opens here.</p>}</NoteSpace>
        )}
      </div>
    </Page>
  );
}

/** Where a note would stand. */
const NoteSpace = ({ children }: { children: ReactNode }) => (
  <><i className="note-wall" aria-hidden="true" /><div className="note-part"><div className="note-open">{children}</div></div></>
);

/** A link led to a document that isn't listed. While it looks again the words stay, or the focus would go with them. */
function Missing({ looking, onRetry, onDismiss }: { looking: boolean; onRetry: () => void; onDismiss: () => void }) {
  const [asked, setAsked] = useState(false);
  if (looking && !asked) return <Loading label="Opening the document…" />;
  return (
    <Notice tone="bad">
      This document is unavailable in the current folder. It may have moved, or the folder may have changed.{" "}
      <Press type="button" className="link mr-3" disabled={looking} onClick={() => { setAsked(true); onRetry(); }}>Try again</Press>
      <button type="button" className="link" onClick={onDismiss}>Dismiss</button>
    </Notice>
  );
}

// --- The list --------------------------------------------------------------------

const FIRST = 30;

/** The first rows, and a link for the rest. */
function List<T>({ items, noun, children }: { items: T[]; noun: string; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul>{(all ? items : items.slice(0, FIRST)).map(children)}</ul>
      {items.length > FIRST && (
        <button type="button" className="link rest" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length} ${noun}`}</button>
      )}
    </>
  );
}

/** A name, a quiet line under it, and at its right end a time. */
function Row({ name, about, when, title, open, onClick, children }: { name: string; about: string; when?: string; title?: string; open: boolean; onClick: () => void; children?: ReactNode }) {
  return (
    <li className={cn("note-row", !!children && "more")}>
      <button type="button" title={title} aria-current={open || undefined} onClick={onClick}>
        <b>{name}</b>
        <span>{about}</span>
        {when && <span>{when}</span>}
      </button>
      {children}
    </li>
  );
}

interface RowProps { openPath?: string; onOpen: (doc: DocFile) => void; menus: boolean }

/** memo: a vault has thousands, and the list is drawn again with every letter in the filter. */
const NoteRow = memo(function NoteRow({ doc, openPath, onOpen, menus }: { doc: DocFile } & RowProps) {
  const { name, folder, day } = noteLabel(doc.name);
  const open = doc.path === openPath;
  // The day of a meeting, where the note was changed on another one.
  const about = [folder || (doc.kind === "vault" ? "Vault root" : ""), day && !name.includes(formatDate(day)) && formatDate(day) !== formatDate(doc.modified) && formatDate(day)].filter(Boolean).join(", ");
  return (
    <Row name={name} about={about} when={formatRelative(doc.modified)} title={doc.path} open={open} onClick={() => onOpen(doc)}>
      {/* On a phone the list hides the note's own buttons, so every row has them. */}
      {(open || menus) && (
        <Menu title={`More for ${name}`}>
          {doc.kind === "vault" && <button type="button" onClick={() => openInObsidian(doc)}>Open in Obsidian</button>}
          <button type="button" onClick={() => reveal(doc)}>Show in folder</button>
        </Menu>
      )}
    </Row>
  );
}, (a, b) => a.doc === b.doc && a.onOpen === b.onOpen && a.menus === b.menus && (a.openPath === a.doc.path) === (b.openPath === b.doc.path));

function Vault({ dir, vault, ...row }: { dir: string; vault: ReturnType<typeof useAsync<DocFile[]>> } & RowProps) {
  const [query, setQuery] = useState("");
  // Found by its file name as well as by the name it has here.
  const notes = useMemo(() => (vault.data ?? []).map((doc) => ({ doc, words: `${slashes(doc.name)} ${noteLabel(doc.name).name}`.toLowerCase() })), [vault.data]);
  const q = useDeferredValue(slashes(query.trim().toLowerCase()));
  const found = useMemo(() => (q ? notes.filter((n) => n.words.includes(q)) : notes).map((n) => n.doc), [notes, q]);
  const shown = useMemo(() => <List items={found} noun="notes">{(d) => <NoteRow key={d.path} doc={d} {...row} />}</List>, [found, row.openPath, row.onOpen, row.menus]); // eslint-disable-line react-hooks/exhaustive-deps

  if (vault.loading) return <Loading label="Reading vault…" />;
  if (vault.error) return <ErrorState message={vault.error} onRetry={vault.reload} />;
  if (notes.length === 0) return (
    <EmptyState title={`No Markdown files found in ${dir || "this snapshot"}.`}>
      {dir && <Link to="/settings?tab=knowledge" className="btn">Choose another folder</Link>}
    </EmptyState>
  );
  return (
    <>
      <input className="field" aria-label="Filter the vault" placeholder="Filter by name or folder" value={query} onChange={(e) => setQuery(e.target.value)} />
      {/* Always there, so that its words are read out. */}
      <p role="status" className="hint">{q && (found.length ? `${found.length} of ${count(notes.length, "note")}` : `No note has “${query.trim()}” in its name or folder.`)}</p>
      {shown}
    </>
  );
}

function SyncButton({ dir }: { dir: string }) {
  const [syncing, setSyncing] = useState(false);
  function sync() {
    setSyncing(true);
    api
      .syncVaultGit(dir)
      .then((msg) => notify.success(msg))
      .catch((e) => notify.error(`Sync failed: ${messageOf(e)}`))
      .finally(() => setSyncing(false));
  }
  return (
    <Button title="Commit, pull and push the vault" disabled={syncing} onClick={sync}>
      {syncing && <Spinner />}
      {syncing ? "Syncing…" : "Sync to GitHub"}
    </Button>
  );
}

// --- The vault check-up ------------------------------------------------------------

function useVaultCheck(vaultDir: string) {
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setReport(await api.vaultDoctor(vaultDir));
    } catch (e) {
      setReport(null);
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (busy || !report?.patch) return;
    const target = report.contractRel ?? "CLAUDE.md";
    setBusy(true);
    try {
      // Append-only: never overwrite the existing contract body.
      let existing = "";
      if (report.contractRel) {
        existing = await api.readVaultFile(vaultDir, target);
      }
      const next = existing ? `${existing.replace(/\s+$/, "")}\n${report.patch}` : report.patch;
      await api.writeVaultFile(vaultDir, target, next);
      notify.success(`${target} updated.`);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
    await run(); // re-diagnose, a good patch moves toward healthy
  }

  return { report, error, busy, run, apply };
}

function VaultCheck({ check: { report, error, busy, run, apply }, onClose }: { check: ReturnType<typeof useVaultCheck>; onClose: () => void }) {
  const target = report?.contractRel ?? "CLAUDE.md";
  return (
    <Opened title="Vault check-up" focus onClose={onClose} meta="Compares the folders CLAUDE.md names with the ones that are there.">
      <div className="text">
        {error ? <ErrorState message={error} onRetry={() => void run()} /> : !report && <Loading label="Checking…" />}
        {report?.healthy && <Status tone="ok">CLAUDE.md and the folders agree, nothing to change.</Status>}
        {report && !report.healthy && (
          <>
            <ul>
              {report.findings.map((f, i) => (
                <li key={i} className="pb-3">
                  <b className="block first-letter:uppercase">{f.kind.replace(/-/g, " ")}</b>
                  <Markdown text={f.detail} className="text-muted" />
                </li>
              ))}
            </ul>
            {report.patch && (
              <div className="reading mt-3">
                <p>{report.contractRel ? `Proposed addition to ${target}.` : `Proposed new ${target}.`} Review it, then apply.</p>
                <pre className="whitespace-pre-wrap"><code>{report.patch.trim()}</code></pre>
                <Button disabled={busy} onClick={() => void apply()}>Apply to {target}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </Opened>
  );
}

// --- The memory inbox ---------------------------------------------------------------

function useInbox(vaultDir: string) {
  const [items, setItems] = useState<InboxProposal[]>([]);
  const [busy, setBusy] = useState<string | null>(null); // proposal id being decided
  const busyRef = useRef(false);
  const pending = useMemo(() => items.filter((p) => p.status === "pending"), [items]);

  useEffect(() => {
    if (vaultDir) api.inboxList().then(setItems).catch(() => setItems([]));
  }, [vaultDir]);

  /** One decision at a time; afterwards the list is read again. */
  async function settle(id: string, work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(id);
    try {
      await work();
    } catch (e) {
      notify.error(e);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const decide = (p: InboxProposal, approve: boolean) =>
    settle(p.id, async () => {
      await api.inboxDecide(vaultDir, p.id, approve);
      setItems(await api.inboxList());
      if (approve) notify.success(`Approved, now in ${p.targetRel}`);
      else notify.info("Rejected (vault untouched).");
    });

  const approveAll = () =>
    settle("all", async () => {
      const r = await api.inboxDecideAll(vaultDir);
      setItems(await api.inboxList());
      if (r.failed > 0) notify.error(`Approved ${r.approved}, ${r.failed} failed. ${r.firstError ?? ""}`);
      else notify.success(`Approved ${r.approved} note${r.approved === 1 ? "" : "s"}.`);
    });

  return { total: items.length, pending, busy, decide, approveAll };
}
type InboxState = ReturnType<typeof useInbox>;

function Decide({ p, inbox }: { p: InboxProposal; inbox: InboxState }) {
  return (
    <>
      <Button size="sm" aria-label={`Approve ${p.title}`} disabled={inbox.busy !== null} onClick={() => void inbox.decide(p, true)}>{inbox.busy === p.id && <Spinner />}Approve</Button>
      <Button size="sm" className="no" aria-label={`Reject ${p.title}`} disabled={inbox.busy !== null} onClick={() => void inbox.decide(p, false)}>Reject</Button>
    </>
  );
}

/** "New note, came up in two sessions this week". What has no reason says where it comes from. */
function about(p: InboxProposal) {
  const why = p.reason.trim().replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (c) => c.toLowerCase()).replace(/\.$/, "") || (p.sources[0] && `from ${p.sources.map((s) => s.label).join(", ")}`);
  return [p.op === "create" ? "New note" : `Change to ${noteLabel(p.targetRel).name}`, why].filter(Boolean).join(", ");
}

function Inbox({ inbox, openId, onOpen }: { inbox: InboxState; openId?: string; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const { pending, total, busy } = inbox;
  if (!total) return null;
  const more = pending.length - 3;
  return (
    <section className="notes-inbox" aria-label="Memory inbox">
      <div className="notes-head">
        <h2>Memory inbox{pending.length > 0 && <small> {pending.length}</small>}</h2>
        {pending.some((p) => p.op === "create") && <Press type="button" className="link" disabled={busy !== null} onClick={() => void inbox.approveAll()}>Approve all new notes</Press>}
      </div>
      {pending.length === 0 && <p className="hint">Nothing waiting, {total} decided.</p>}
      <ul>
        {(all ? pending : pending.slice(0, 3)).map((p) => (
          <li key={p.id}>
            <b>{p.title}</b>
            <small>{about(p)}</small>
            <small className="wrap-anywhere">{p.op === "create" ? "Adds" : "Changes"} {p.targetRel}</small>
            <div>
              <Decide p={p} inbox={inbox} />
              <button type="button" className="link" aria-label={`${p.op === "update" ? "Compare" : "Preview"} ${p.title}`} aria-current={p.id === openId || undefined} onClick={() => onOpen(p.id)}>{p.op === "update" ? "Compare" : "Preview"}</button>
            </div>
          </li>
        ))}
      </ul>
      {more > 0 && <button type="button" className="link rest" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `${more} more`}</button>}
    </section>
  );
}

/** A proposal in full: a new note as it will read, a change line by line against the note that is there, and what it comes from. */
function Proposal({ p, inbox, vaultDir, onClose }: { p: InboxProposal; inbox: InboxState; vaultDir: string; onClose: () => void }) {
  const { data: diff } = useAsync(async () => {
    if (p.op !== "update") return [];
    const existing = await api.readVaultFile(vaultDir, p.targetRel).catch(() => "");
    // Compare bodies: strip the existing note's frontmatter (same regex as
    // parseMeetingNote) so the refreshed provenance block doesn't drown the diff.
    return lineDiff(existing.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim(), p.body.trim());
  }, [p]);

  function source(s: InboxSource, i: number) {
    const to = s.kind === "session" && s.projectId && s.sessionId
      ? sessionLink({ projectId: s.projectId, sessionId: s.sessionId, messageUuid: s.messageUuid })
      : s.rel && noteLink(vaultDir, s.rel, "vault");
    return <li key={i}>{to ? <Link to={to} className="link">{s.label}</Link> : s.label}</li>;
  }

  return (
    <Opened
      title={p.title}
      focus
      onClose={onClose}
      meta={<><span>{p.op === "create" ? "Adds" : "Changes"} {p.targetRel}</span><span className="does"><Decide p={p} inbox={inbox} /></span></>}
      beside={p.sources.length > 0 && <section><h2>Comes from</h2><ul className="sources">{p.sources.map(source)}</ul></section>}
    >
      <div role="region" aria-label="Proposed text" tabIndex={0} className="text">
        {p.reason && <p className="why">{p.reason}</p>}
        {p.op !== "update" ? (
          <Markdown text={p.body} />
        ) : !diff ? (
          <Loading label="Comparing with the existing note…" />
        ) : (
          <div className="reading">
            <pre><code>
              {diff.map((d, i) => (
                <span key={i} className={cn("flex", d.t === "add" ? "text-good" : d.t === "del" ? "text-error" : "text-muted")}>
                  <span className="w-5 flex-none">{d.t === "add" ? "+" : d.t === "del" ? "−" : ""}</span>
                  <span className="min-w-0 whitespace-pre-wrap">{d.line || " "}</span>
                </span>
              ))}
            </code></pre>
          </div>
        )}
      </div>
    </Opened>
  );
}
