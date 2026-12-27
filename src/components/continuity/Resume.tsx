import { useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { SessionSummary } from "../../types";
import { dispatch, useContinuity, type Checkpoint, type Choice, type Correction, type Fact, type Snapshot, type Source } from "../../lib/continuity/client";
import { formatStamp } from "../../lib/format";
import { useMissions, type Mission } from "../../lib/missions";
import { Button, cn, Field, focusGroup, Notice, Press, Section, Status } from "../ui";
import { connected, lastKnown, PrivateAsk, savedStep, stoppingPoint, waiting } from "./PrivateAsk";
import { Handoff } from "./Handoff";
import { Evidence, sourceName, When } from "./parts";
import { preview } from "./PrivateGroup";

// Only navigate to supported internal readers. A local reference may also
// be a file path, which must never become a launch instruction or URL.
function route(c: Checkpoint, missions: Mission[]) {
  const { localRef, source } = c.latest;
  const session = /^\/projects\/([^/?#]+)\/sessions\/([^/?#]+)$/.exec(localRef);
  const mission = /^\/missions\/([^/?#]+)$/.exec(localRef);
  const safe = (s: string) => !!s && !/[\\/:|\0]/.test(s) && s !== "." && !s.includes("..");
  try {
    if (session && ["codex", "claude", "antigravity"].includes(source)) {
      const projectId = decodeURIComponent(session[1]), sessionId = decodeURIComponent(session[2]);
      if (safe(projectId) && safe(sessionId)) return { projectId, sessionId, to: localRef };
    }
    if (mission && source === "missions") {
      const id = decodeURIComponent(mission[1]);
      const m = missions.find(x => x.id === id);
      if (m && safe(id)) return { projectId: m.projectId, missionId: id, title: m.title, to: localRef };
    }
  } catch { /* Keep the saved handoff on malformed links. */ }
  return null;
}

// SessionView performs the only transcript read. On failure recover locally
// from the exact route, without putting private data into router history.
export function MissingSession({ projectId, sessionId, retry, children }: {
  projectId: string; sessionId: string; retry: () => void; children: ReactNode;
}) {
  const s = useContinuity();
  const work = s?.checkpoints.filter(c => {
    const link = route(c, []);
    return link?.projectId === projectId && link.sessionId === sessionId;
  });
  if (!work?.length) return children;
  return (
    <div className="grid max-w-[60ch] justify-items-start gap-5 [overflow-wrap:anywhere]">
      <Notice tone="bad" className="mb-0">Session unavailable: its transcript is gone or can't be read. Last known handoff:</Notice>
      {work.map((c) => (
        <article key={c.id}>
          <h2>{c.projectLabel || c.goal?.text || "Saved work"}</h2>
          <p className="text-muted">{sourceName(c.latest.source)}, <When at={c.latest.at} /></p>
          <p className="selectable whitespace-pre-line">{stoppingPoint(c)}</p>
          {c.blocker && !waiting(c) && <Status tone="warn">Blocked by: {c.blocker.text}</Status>}
          <p className="selectable">Next: {savedStep(c)}</p>
        </article>
      ))}
      <Button onClick={e => { focusGroup(e.currentTarget); retry(); }}>Try again</Button>
    </div>
  );
}

type Props = { projectId?: string; projectPath?: string; sessions?: SessionSummary[] };
/** `otherwise` leads while no saved work does. `children` stand between what leads and the other work, on the page of a project below the other work. */
type Around = { otherwise?: ReactNode; children?: ReactNode };
export function Resume({ otherwise, children, ...props }: Props & Around) {
  const s = useContinuity();
  if (!s || (!s.checkpoints.length && !s.unassigned.length && !s.recommendation.suggested &&
    !s.hasGlobalKnowledge && !s.knowledgeProjects?.length)) return props.projectId ? <Columns more={children} /> : <>{otherwise}{children}</>;
  return <Handoffs key={props.projectId} {...props} s={s} otherwise={otherwise}>{children}</Handoffs>;
}

/** The page of a project: what leads and the private questions, beside them the other work and `more`, the ways to the rest. */
const Columns = ({ children, other, more }: { children?: ReactNode; other?: ReactNode; more: ReactNode }) => (
  <section aria-label="Resume work" className="project-work">
    <div>{children}</div>
    <div>{other}<div className="more">{more}</div></div>
  </section>
);

export function useProjectScopes({ projectId, projectPath, sessions, s }: Props & { s: Snapshot | null }) {
  const missions = useMissions();
  const projects = new Map<string, string>();
  const scope = new Set([projectId]);
  const path = (p: string) => p.replace(/^\\\\\?\\/, "").replaceAll("\\", "/").replace(/\/$/, "").toLowerCase();
  for (const root of s?.roots ?? []) {
    projects.set(root.id, root.path.replace(/^\\\\\?\\/, ""));
    if (projectPath && path(root.path) === path(projectPath)) scope.add(root.id);
  }
  const links = useMemo(() => new Map(s?.checkpoints.map(c => [c.id, route(c, missions)])), [s?.checkpoints, missions]);
  // Projects can fold Codex and Antigravity sessions into a Claude project.
  // Use the already loaded session index rather than matching display names.
  const merged = new Set(sessions?.filter(x => x.tool === "codex" || x.tool === "antigravity").map(x => x.id));
  for (const c of s?.checkpoints ?? []) {
    if (!c.projectId || c.relinked) continue;
    const link = links.get(c.id);
    if (link?.projectId === projectId || (link?.sessionId && merged.has(link.sessionId))) scope.add(c.projectId);
    const label = c.projectLabel || link?.title;
    if (label && !projects.has(c.projectId)) projects.set(c.projectId, label);
  }
  return { projects, scope, links };
}

/** Saved work can always be shown, if need be as last known. A suggestion from Calendar & tasks only while they are being read. */
function usable(s: Snapshot, x: Choice) {
  const source = s.sources[x.source];
  return x.localRef === "/deck" ? !s.paused && source?.enabled && source.status === "fresh" : s.checkpoints.some((c) => c.id === x.id);
}

export const isOpenCheckpoint = (c: Checkpoint) => !c.done && !c.dismissed && !snoozed(c);
/** Whether saved work leads Today: what is recommended, what you are working on, or without any suggestion the newest open handoff. */
export function hasLead(s: Snapshot | null) {
  if (!s) return false;
  const { suggested, current, alternatives } = s.recommendation;
  return [suggested, current].some((x) => x && usable(s, x)) ||
    (!alternatives.some((x) => usable(s, x)) && [...s.checkpoints, ...s.unassigned].some(isOpenCheckpoint));
}

const SOURCE_STATE: Record<Source["status"], string> = {
  fresh: "check the original before continuing",
  paused: "continuity is paused",
  off: "its source is switched off",
  gap: "some of its activity couldn't be checked",
  stale: "its source hasn't been checked lately",
  disconnected: "its source is unavailable",
  waiting: "its source hasn't answered yet",
};

/** Why this is only the last known state. Empty while its source is connected and recent. */
function unsure(s: Snapshot, c: Checkpoint, link: ReturnType<typeof route> | undefined, choice?: Choice) {
  const { source } = c.latest;
  if (!lastKnown(s, c, choice) && (link || !["missions", "claude", "codex", "antigravity"].includes(source))) return "";
  return `Last known, ${SOURCE_STATE[s.paused ? "paused" : s.sources[source]?.status ?? "disconnected"]}`;
}

function Handoffs({ projectId, projectPath, sessions, s, otherwise, children }: Props & Around & { s: Snapshot }) {
  const { projects, scope, links } = useProjectScopes({ projectId, projectPath, sessions, s });
  const [all, setAll] = useState(false);
  const [held, hold] = useState<string[]>([]); // rows that were opened stay, wherever newer work pushes them
  const checkpoints = s.checkpoints.filter(c => !projectId || (c.projectId && scope.has(c.projectId)))
    .map(c => ({ ...c, projectLabel: c.projectLabel || projects.get(c.projectId!) || "Saved work" }));
  if (!checkpoints.length && (projectId || (!s.unassigned.length && !s.recommendation.suggested))) {
    const ids = s.knowledgeProjects?.filter(id => !projectId || scope.has(id)) ?? [];
    // An independent confirmation can outlive every checkpoint. Keep the
    // workspace recommendation out of this empty project's shortcuts.
    const ask = (s.hasGlobalKnowledge || ids.length > 0) &&
      <PrivateAsk small={!projectId} projectId={ids.length === 1 ? ids[0] : projectId} snapshot={{ ...s, checkpoints,
        recommendation: { ...s.recommendation, current: null, suggested: null, alternatives: [], warnings: [],
          reason: "No saved recommendation here." } }} />;
    return projectId ? <Columns more={children}>{ask}</Columns> : <>{otherwise}{children}{ask}</>;
  }
  const byId = new Map(checkpoints.map(c => [c.id, c]));
  const r = s.recommendation;
  const here = (x: Choice) => (!projectId || byId.has(x.id)) && usable(s, x);
  const current = r.current && here(r.current) ? r.current : null;
  const suggested = r.suggested && here(r.suggested) ? r.suggested : null;
  const alternatives = r.alternatives.filter(x => here(x) && x.id !== current?.id);
  // The first matching alternative or open saved handoff leads Project
  // Detail when the workspace focus and recommendation are both elsewhere.
  const local = projectId && !current && !suggested ? alternatives.shift() : null;
  // Each one is "what · why", and a name can have a dot of its own. That a step is only last known stands on its own line already.
  const warnings = suggested ? r.warnings.filter((w) => !w.startsWith("Last known step. ")).map((w) => w.replace(/ · (?=[^·]*$)/, ": ")) : [];
  const saved: Checkpoint[] = checkpoints.filter(c => c.id !== current?.id && c.id !== suggested?.id &&
    c.id !== local?.id && !alternatives.some(a => a.id === c.id));
  if (!projectId) saved.push(...s.unassigned);
  const firstOpen = saved.findIndex(isOpenCheckpoint);
  const firstSaved = !current && !suggested && !local && !alternatives.length && firstOpen >= 0 ? saved.splice(firstOpen, 1)[0] : null;
  const projectStep = projectId ? current ?? suggested ?? local : null;
  const projectWork = projectId && !projectStep ? firstSaved : null;
  const askProject = (projectStep && byId.get(projectStep.id)?.projectId) || projectWork?.projectId || checkpoints[0]?.projectId;
  const reason = !projectId && r.suggested && !suggested ? "No recommendation right now."
    : suggested || !projectId ? r.reason : projectWork || projectStep ? "" : "No recommendation for this project.";
  const second = suggested && current && current.id !== suggested.id ? current : null;

  // On the page of a project its name stands above. Only when folders with different names belong to it, each entry says which.
  const named = !projectId || new Set(checkpoints.map((c) => c.projectLabel)).size > 1;
  const why = reason && <>{suggested && suggested.id === current?.id && "Recommended next. "}{reason}{warnings.map((w) => <div key={w}><Status tone="warn">{w}</Status></div>)}</>;
  const work = (c: Checkpoint, choice?: Choice, more?: Pick<WorkProps, "row" | "lead" | "reason">) => (
    <Work key={c.id} {...{ s, c, choice, projects, ...more }} link={links.get(c.id)} title={named && !more?.row ? nameOf(c) : ""} />
  );
  // The first one leads the page in big letters. The other stands below it: what you work on, when something else is recommended.
  const first = suggested ?? current ?? local;
  const leads = [
    first ? { title: first === suggested && suggested.id !== current?.id ? "Recommended next" : projectId && first !== local ? "Working on" : "Where you left off", id: first.id, choice: first, c: byId.get(first.id) }
      : firstSaved && { title: "Where you left off", id: firstSaved.id, choice: undefined, c: firstSaved },
    second && { title: "Working on", id: second.id, choice: second, c: byId.get(second.id) },
  ].filter((x) => !!x);
  const rows = [
    ...alternatives.map((x) => ({ choice: x, c: byId.get(x.id) })),
    ...saved.map((c) => ({ choice: undefined, c })),
  ].map((r) => ({ ...r, id: (r.c ?? r.choice!).id }));
  const shown = rows.filter((r, i) => all || i < 5 || held.includes(r.id));
  const moreRows = (all ? rows.length > 5 : rows.length > shown.length) && (
    <button type="button" className={cn("link", !projectId && "mt-1")} aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Show fewer" : `${projectId ? "" : "Show "}${rows.length - shown.length} more`}
    </button>
  );
  const lead = <>
    {/* The keys keep what is being typed in an entry when a recommendation comes, goes or becomes the current work. */}
    {leads.map(({ title, id, choice, c }, i) => (
      <Section key={id} small title={title}>
        {[c ? work(c, choice, { lead: i > 0 ? undefined : projectId ? "project" : "today", reason: i === 0 && why }) : <DeckLead key={id} choice={choice!} reason={why} />]}
      </Section>
    ))}
    {!leads.length && (otherwise ?? (reason && <p className="text-muted">{reason}</p>))}
  </>;
  const other = rows.length > 0 && (
    <Section small title="Other work" right={projectId && moreRows}>
      <ul>
        {shown.map(({ id, choice, c }) =>
          c ? (
            <Row key={id} slim={!!projectId} onOpen={() => hold((ids) => [...ids, id])} title={titleOf(c, choice)} note={[choice ? "alternative" : stateOf(c), c.pinned && "pinned"].filter(Boolean).join(", ")}
              about={<>{named && `${c.projectLabel || (hasStep(c) && c.goal ? preview(c.goal.text) : "no project")}, `}{sourceName(c.latest.source)}, <When at={c.latest.at} /></>}>
              {work(c, choice, { row: true })}
            </Row>
          ) : (
            <Row key={id} slim={!!projectId} onOpen={() => hold((ids) => [...ids, id])} title={choice!.label} note="alternative" about={<From choice={choice!} />}>
              <DeckControls id={choice!.id} open />
            </Row>
          )
        )}
      </ul>
      {!projectId && moreRows}
    </Section>
  );
  const ask = (
    <PrivateAsk small={!projectId} snapshot={{ ...s, checkpoints, recommendation: { ...r, reason, warnings, alternatives,
      current: current ?? projectStep ?? null, suggested: suggested ?? projectStep ?? null } }} project={projectWork}
      projectId={projectId ? askProject || projectId : undefined} />
  );
  if (projectId) return <Columns other={other} more={children}>{lead}{ask}</Columns>;
  return (
    <section aria-label="Resume work" className="@container grid gap-9 [overflow-wrap:anywhere]">
      {lead}
      {children}
      {other}
      {ask}
    </section>
  );
}

const nameOf = (c: Checkpoint) => c.projectLabel || c.goal?.text || "Unassigned work";
/** Without a step of its own the action only says that the next one is unknown. */
const hasStep = (c: Checkpoint) => !!c.unfinished || waiting(c);
/** What tells one handoff from the next in a list. */
const titleOf = (c: Checkpoint, choice?: Choice) => choice?.label ?? (hasStep(c) ? savedStep(c) : c.goal?.text || stoppingPoint(c));
/** For what takes its own section off the page: the keyboard focus goes on in the group around them all. */
const leave = (from: Element) => focusGroup(from.closest('[aria-label="Resume work"]') ?? from);
const snoozed = (c: Checkpoint) => !!c.laterUntil && c.laterUntil > Date.now();
const stateOf = (c: Checkpoint) => (c.done ? "done" : c.dismissed ? "dismissed" : snoozed(c) ? `put off until ${formatStamp(c.laterUntil!)}` : "");

/** One line per handoff. Opened it is the whole entry, which then keeps what is typed in it. */
function Row({ title, note, about, slim, onOpen, children }: { title: string; note: string; about: ReactNode; slim?: boolean; onOpen: () => void; children: ReactNode }) {
  const [seen, setSeen] = useState(false);
  return (
    <li>
      <details className="group" onToggle={(e) => { if (e.currentTarget.open) { setSeen(true); onOpen(); } }}>
        {slim ? <summary className="row slim"><b title={title}>{title}</b><span>{about}{note && `, ${note}`}</span></summary> : <summary className="row list-item py-1.5 text-right whitespace-nowrap">
          <span className="inline-grid w-[calc(100%-1rem)] grid-cols-[minmax(0,1fr)_auto] gap-x-4 text-left align-top whitespace-normal">
            <b className="line-clamp-2 group-open:line-clamp-none">{title}</b>
            <span className="text-muted">{note}</span>
            <span className="col-span-2 text-muted">{about}</span>
          </span>
        </summary>}
        {seen && <div className={slim ? "pt-1 pb-4 text-sm" : "pt-0.5 pb-3 pl-4"}>{children}</div>}
      </details>
    </li>
  );
}

/** Where a suggestion from Calendar & tasks comes from, and when it is due. */
const From = ({ choice }: { choice: Choice }) => <>{sourceName(choice.source)}{choice.dueAt && <>, {choice.source === "tasks" && "due "}<When at={choice.dueAt} /></>}</>;

function DeckLead({ choice, reason }: { choice: Choice; reason: ReactNode }) {
  return (
    <article className="lead">
      <p className="about"><From choice={choice} /></p>
      <p className={stepClass(choice.label)}>{choice.label}</p>
      <p className="mt-3"><Link to="/deck" className="btn btn-main btn-lg">Open Calendar & tasks</Link></p>
      {reason && <div className="why">{reason}</div>}
      <DeckControls id={choice.id} />
    </article>
  );
}

/** What can be done with a suggestion from Calendar & tasks. `open` adds the way there, where no button leads there already. */
function DeckControls({ id, open }: { id: string; open?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function defer(until: number | null) {
    setBusy(true);
    setError(false);
    try { await dispatch({ type: "deferDeck", id, until }); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  return (
    <div role="group" aria-label="Hide this recommendation on this PC" className={open ? undefined : "mt-3"}>
      <p className="text-muted">Hiding this here leaves your calendar and tasks unchanged.</p>
      <div className="flex flex-wrap gap-x-5 gap-y-1 py-1">
        {open && <Link className="link" to="/deck">Open Calendar & tasks</Link>}
        <Press type="button" className="link" disabled={busy} onClick={(e) => { leave(e.currentTarget); defer(Date.now() + 3_600_000); }}>Later, 1 hour</Press>
        <Press type="button" className="link" disabled={busy} onClick={(e) => { leave(e.currentTarget); defer(null); }}>Dismiss</Press>
      </div>
      {error && <Notice tone="bad" className="mt-1.5 mb-0">Couldn't hide this recommendation. Try again.</Notice>}
    </div>
  );
}

type WorkProps = {
  s: Snapshot; c: Checkpoint; choice?: Choice; title: string; reason?: ReactNode;
  /** It leads this page: its next step stands there in big letters. */
  lead?: "today" | "project";
  /** Opened below a line that says already what it is and where it comes from. */
  row?: boolean;
  projects: Map<string, string>; link?: ReturnType<typeof route>;
};
/** The bigger a step is written, the shorter it has to be. */
export const stepClass = (text: string) => cn("next selectable", text.length > 220 ? "text" : text.length > 90 && "long");
function Work({ s, c, choice, title, reason, lead, row, projects, link }: WorkProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const doubt = unsure(s, c, link, choice);
  const checked = s.sources[c.latest.source]?.lastAt;
  // One fact is often two things at once: what came out last is also the last activity.
  const facts: { names: string[]; fact: Fact }[] = [];
  for (const [name, fact] of [["Goal", c.goal], ["Outcome", c.outcome], ["Last activity", c.latest], ["Blocker", c.blocker],
    [waiting(c) ? "Recorded step" : "Next step", hasStep(c) ? c.action : null]] as [string, Fact | null][]) {
    const same = facts.find((f) => f.fact.text === fact?.text && f.fact.at === fact.at);
    if (same) same.names.push(name.toLowerCase());
    else if (fact) facts.push({ names: [name], fact });
  }
  const evidence = [
    ...facts.map(({ names, fact }) => ({ label: [...names, origin(fact)].join(", "), text: fact.text, at: fact.at })),
    ...(checked ? [{ label: "Last check of this source", text: formatStamp(checked) }] : []),
  ];
  const about = [lead && title, stateOf(c), c.pinned && c.id !== s.recommendation.suggested?.id && "pinned", !c.projectId && "no project"].filter(Boolean).join(", ");
  const stopped = stoppingPoint(c);
  const blocked = c.blocker && !waiting(c) ? c.blocker.text : "";
  const step = choice?.label ?? savedStep(c);
  const review = !s.paused && <Handoff key="review" button={lead === "project"} selection={{ kind: "checkpoint", id: c.id, revision: c.revision,
    policyRevision: s.policyRevision }} projectId={c.projectId} />;
  return (
    <article className={lead ? "lead" : row ? undefined : "py-1.5"}>
      {title && !lead && <h3>{title}</h3>}
      {!row && <p className={lead ? cn("about", !title && "first-letter:uppercase") : "text-muted first-letter:uppercase"}>{about && `${about}, `}{sourceName(c.latest.source)}, <When at={c.latest.at} /></p>}
      {doubt && <p><Status tone="warn">{doubt}</Status></p>}
      {stopped !== blocked && !(row && stopped === titleOf(c, choice)) && <p className={lead ? "done selectable" : "selectable max-w-[60ch] whitespace-pre-line"}>{stopped}</p>}
      {blocked && <p><Status tone="warn">Blocked by: {blocked}</Status></p>}
      {c.conflict && <p><Status tone="warn">New evidence conflicts with your correction. Check the evidence.</Status></p>}
      {choice || hasStep(c) ? !row && <p className={lead ? stepClass(step) : "max-w-[60ch]"}><span className="text-muted">Next: </span><span className="selectable">{step}</span></p>
        : <p className="text-muted">{step}</p>}
      <div className={cn("flex flex-wrap items-center gap-x-5 gap-y-1 [&>.handoff]:contents", lead ? "mt-3 text-sm" : "py-1")}>
        {link && connected(s, c) && <Link key="open" className={!lead ? "link" : cn("btn", lead === "today" && "btn-main btn-lg")} to={link.to}>{link.sessionId ? "Open session" : "Open mission"}</Link>}
        {lead === "project" && review}
        {lead && <i key="line" className="h-1 basis-full" />}
        <button key="evidence" type="button" className="link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "Hide evidence" : `Evidence (${evidence.length})`}
        </button>
        {open && <div key="facts" id={id} className="order-1 basis-full"><Evidence items={evidence} /></div>}
        <Corrections key={s.policyRevision} c={c} projects={projects} />
        {lead !== "project" && review}
      </div>
      {reason && <div className="why">{reason}</div>}
    </article>
  );
}

/** Where a fact comes from, and how sure it is. What isn't sure says so. */
function origin(f: Fact) {
  const from = f.source === "user" ? "" : sourceName(f.source);
  return [f.provenance === "inferred" ? `inferred from ${from || "your words"}` : from,
    f.provenance === "userConfirmed" && "confirmed by you", f.confidence === "low" && "low confidence"].filter(Boolean).join(", ") || "you";
}

/** Stands in the line of links of its entry; what it opens takes the lines below them. */
function Corrections({ c, projects }: Pick<WorkProps, "c" | "projects">) {
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState("");
  const [projectId, setProject] = useState("");
  const [split, setSplit] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function apply(edit: Correction) {
    if (busy) return;
    setError("");
    setBusy(true);
    try { await dispatch({ type: "correct", id: c.id, edit }); }
    catch { setError("Couldn't save. Check the latest evidence and try again."); }
    finally { setBusy(false); }
  }
  const later = snoozed(c);
  const line = "flex flex-wrap items-end gap-2 md:[&>.btn]:min-h-8.5";
  const grow = "min-w-0 flex-[1_1_11rem]";
  return (
    <div role="group" aria-label="Correct this handoff" className="contents">
      <button type="button" className="link" aria-expanded={editing} onClick={() => setEditing(!editing)}>Change next step</button>
      <Press type="button" className="link" disabled={busy} onClick={(e) => { leave(e.currentTarget); apply({ type: "later", until: later ? null : Date.now() + 3_600_000 }); }}>
        {later ? "Resume now" : "Later, 1 hour"}
      </Press>
      <button type="button" className="link" aria-expanded={more} onClick={() => setMore(!more)}>More corrections</button>
      {editing && (
        <form className={`order-1 max-w-[60ch] basis-full py-1.5 ${line}`} onSubmit={(e) => { e.preventDefault(); void apply({ type: "replace", text: text.trim() }); }}>
          <Field label="Next step" className={grow}>
            <input className="field" value={text} autoComplete="off" maxLength={512} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Button type="submit" disabled={busy || !text.trim()}>Save step</Button>
          {c.action.source === "user" && <Button type="button" disabled={busy} onClick={() => apply({ type: "replace", text: "" })}>Restore original</Button>}
        </form>
      )}
      {more && (
        <div className="order-1 grid max-w-[60ch] basis-full gap-3 py-1.5">
          <p className="text-muted">Changes apply here only. External tasks and missions stay unchanged.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => apply({ type: "pin", pinned: !c.pinned })}>{c.pinned ? "Unpin" : "Pin"}</Button>
            <Button disabled={busy} onClick={() => apply({ type: "done", done: !c.done })}>{c.done ? "Reopen" : "Already done"}</Button>
            <Button disabled={busy} onClick={() => apply({ type: "dismiss", dismissed: !c.dismissed })}>{c.dismissed ? "Restore suggestion" : "Dismiss"}</Button>
          </div>
          <form className={line} onSubmit={(e) => { e.preventDefault(); void apply({ type: "waiting", text: waiting.trim() }); }}>
            <Field label="Waiting on" className={grow}>
              <input className="field" value={waiting} autoComplete="off" maxLength={512} onChange={(e) => setWaiting(e.target.value)} />
            </Field>
            <Button type="submit" disabled={busy || !waiting.trim()}>Save blocker</Button>
            {c.waiting && <Button type="button" disabled={busy} onClick={() => apply({ type: "waiting", text: "" })}>Clear wait</Button>}
          </form>
          <div className={line}>
            <Field label="Wrong project" className={grow}>
              <select className="field" value={projectId} onChange={(e) => setProject(e.target.value)}>
                <option value="">Choose another</option>
                {[...projects].map(([id, name]) => id !== c.projectId && <option key={id} value={id}>{name}</option>)}
              </select>
            </Field>
            <Button disabled={busy || !projects.has(projectId)} onClick={() => apply({ type: "relink", projectId })}>Link project</Button>
            <Link className="link mb-0.5" to="/settings?tab=general">Add folder</Link>
          </div>
          <div className={line}>
            <Field label="A new objective began at" className={grow}>
              <input className="field" type="datetime-local" step="1" value={split} onChange={(e) => setSplit(e.target.value)} />
            </Field>
            <Button disabled={busy || !(Date.parse(split) <= c.latest.at)} onClick={() => apply({ type: "split", at: Date.parse(split) })}>Split objective</Button>
          </div>
        </div>
      )}
      {error && <Notice tone="bad" className="order-1 mb-0 basis-full">{error}</Notice>}
    </div>
  );
}
