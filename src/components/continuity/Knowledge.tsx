import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../api";
import {
  dispatch,
  type Control, type KnowledgeEntry, type KnowledgeHit, type Snapshot,
} from "../../lib/continuity/client";
import { formatStamp } from "../../lib/format";
import type { SessionSummary } from "../../types";
import { Button, Field, Notice, Status, Switch } from "../ui";
import { useProjectScopes } from "./Resume";
import { Handoff } from "./Handoff";
import { sourceName, When } from "./parts";
import { Confirm, KIND, Part, preview, PrivateGroup, Statement } from "./PrivateGroup";

type Props = { projectId?: string; projectPath?: string; sessions?: SessionSummary[] };

export function Knowledge({ panel, ...props }: Props & { panel?: HTMLElement | null }) {
  return <PrivateGroup name="Private knowledge" panel={panel}>{s => <Workspace {...props} s={s} key={props.projectId} />}</PrivateGroup>;
}

function Workspace({ s, ...props }: Props & { s: Snapshot }) {
  const { projects, scope } = useProjectScopes({ ...props, s });
  for (const c of s.checkpoints) {
    if (c.projectId && !projects.has(c.projectId)) projects.set(c.projectId, c.projectLabel || c.projectId);
  }
  for (const id of s.knowledgeProjects ?? []) if (!projects.has(id)) projects.set(id, "Saved project " + id.slice(0, 8));
  const route = props.projectId;
  const options = route ? [...scope].filter((id): id is string => !!id && id !== route) : [...projects.keys()];
  if (route && (!options.length || s.knowledgeProjects?.includes(route))) options.push(route);
  const [selected, setProject] = useState<string | null>(route ? options[0] : null);
  const project = selected && options.includes(selected) ? selected : route ? options[0] : null;
  // A folder by its last name, as on the project map. Where two have the same one, the start of the id tells them apart.
  const last = (id: string) => (projects.get(id) ?? id).split(/[\\/]/).filter(Boolean).pop() ?? id;
  const label = (id: string | null) => !id ? "all projects" :
    [...projects.keys()].some(o => o !== id && last(o) === last(id)) ? `${last(id)} (${id.slice(0, 6)})` : last(id);
  return <div className="max-w-199">
    <p className="mb-4 max-w-[60ch] pt-1 text-muted">Confirmed on this PC. Your project brief takes precedence.</p>
    <Library key={JSON.stringify([project, s.policyRevision])} s={s} project={project} label={label}
      scope={(!route || options.length > 1) && <Field label="Search scope" className="w-64 max-w-full">
        <select className="field" value={project ?? ""} onChange={e => setProject(e.target.value || null)}>
          {!route && <option value="">Only what holds for all projects</option>}
          {options.map(id => <option key={id} value={id}>{label(id)}, and all projects</option>)}
        </select>
      </Field>} />
  </div>;
}

type LibraryProps = { s: Snapshot; project: string | null; label: (id: string | null) => string };
function Library({ s, project, label, scope }: LibraryProps & { scope: ReactNode }) {
  const [query, setQuery] = useState("");
  const [cross, setCross] = useState(false);
  const [history, setHistory] = useState(false);
  const [draft, setDraft] = useState<KnowledgeHit | "new" | null>(null);
  const [left, setLeft] = useState(false); // then "Add entry" takes the focus back
  const [forget, setForget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const edit = (hit: KnowledgeHit | "new") => { setDraft(hit); setError(false); };
  async function change(control: Control) {
    setBusy(true);
    setError(false);
    try { await dispatch(control); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  if (draft) return <Editor {...{ s, project, label, busy, error, change }} previous={draft === "new" ? null : draft}
    cancel={() => { setDraft(null); setLeft(true); setError(false); }} />;
  return <>
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      {scope}
      <Field label="Search private knowledge" className="min-w-56 flex-1 @xl:max-w-[60ch]">
        <input className="field" type="search" maxLength={512} autoComplete="off" spellCheck={false}
          value={query} onChange={e => setQuery(e.target.value)} />
      </Field>
      <Button autoFocus={left} className="md:min-h-8.5" onClick={() => edit("new")}>Add entry</Button>
    </div>
    <div className="mt-2.5 mb-6 flex flex-wrap gap-x-7 gap-y-1">
      <Switch label="Search all projects" checked={cross} onChange={setCross} />
      <Switch label="Only replaced entries" checked={history} onChange={setHistory} />
    </div>
    <Results key={JSON.stringify([query, cross, history])} {...{ s, project, query, cross, history, label }}
      actions={hit => forget !== hit.id && <>
        {!history && (hit.projectId === project || !hit.projectId) &&
          <Button variant="ghost" aria-label={`Edit ${preview(hit.text)}`} onClick={() => edit(hit)}>Edit</Button>}
        <Button variant="ghost" aria-label={`Forget ${preview(hit.text)}`} onClick={() => { setForget(hit.id); setError(false); }}>Forget</Button>
      </>}
      review={hit => !history && forget !== hit.id && <Handoff selection={{ kind:"knowledge", id:hit.id, at:hit.at, policyRevision:s.policyRevision }} />}
      more={hit => <>
        {forget === hit.id && <Confirm label="Confirm forget" question="Erase this entry and any replacements permanently? This can't be undone.">
          <Button variant="danger" disabled={busy} onClick={() => change({ type: "forgetKnowledge", id: hit.id })}>Erase</Button>
          <Button variant="ghost" onClick={e => {
            const row = e.currentTarget.closest("li");
            setForget(null);
            requestAnimationFrame(() => row?.querySelector<HTMLElement>("[aria-label^=Forget]")?.focus());
          }}>Cancel</Button>
        </Confirm>}
        {forget === hit.id && error && <Notice tone="bad" className="mt-2 mb-0">Couldn't forget the entry. Check the latest history and try again.</Notice>}
      </>} />
  </>;
}

// Remount on scope or policy change. A late reply can never repopulate a
// closed panel, disclose another project's hits or undo a forget operation.
function Results({ s, project, query, cross, history, label, actions, review, more }: LibraryProps & {
  query: string; cross: boolean; history: boolean;
} & Record<"actions" | "review" | "more", (hit: KnowledgeHit) => ReactNode>) {
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    api.continuityLookup(query, { projectId: project, crossProject: cross, history }, s.policyRevision)
      .then(value => { if (active) { setHits(value); setError(false); } })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [query, project, cross, history, s.policyRevision, s.generation, attempt]);
  return <Part title={history ? "Replaced entries" : "Entries"} note={!error && !!hits?.length && `${hits.length} found`}
    empty={error ? <Notice tone="bad" className="mb-0">Couldn't search your private knowledge. <button type="button" className="link" onClick={() => retry(n => n + 1)}>Try again</button></Notice> :
      <span role="status">{hits ? "No matching entries." : "Searching…"}</span>}>
    {(!error && hits || []).map(hit => <Statement key={hit.id} kind={hit.kind} text={hit.text} actions={actions(hit)} review={review(hit)}
      about={<>
        <span>{KIND[hit.kind]}, for {label(hit.projectId)}, <When at={hit.at} /></span>
        {(hit.lastKnown || hit.sources.some(c => s.sources[c.source]?.status !== "fresh")) && <Status tone="warn">Source may be out of date</Status>}
      </>}
      evidence={[
        { label: `Confirmed by you as entry ${hit.id.slice(0, 8)}${hit.replaces ? `, in place of ${hit.replaces.slice(0, 8)}` : ""}`, text: hit.evidence },
        ...hit.sources.map(c => ({ label: `${sourceName(c.source)}, ${label(c.projectId)}`, at: c.at, text: `Activity ${c.id.slice(0, 8)}, version ${c.revision}` })),
      ]}>{more(hit)}</Statement>)}
  </Part>;
}

function Editor({ s, project, label, previous, busy, error, change, cancel }: LibraryProps & {
  previous: KnowledgeHit | null; busy: boolean; error: boolean;
  change: (control: Control) => void; cancel: () => void;
}) {
  const [kind, setKind] = useState<KnowledgeEntry["kind"]>(previous?.kind ?? "decision");
  const [global, setGlobal] = useState(previous ? !previous.projectId : !project);
  const [text, setText] = useState(previous?.text ?? "");
  const [evidence, setEvidence] = useState("");
  const [ref, setRef] = useState("");
  const choices = s.checkpoints.filter(c => c.projectId === project);
  const selected = choices.find(c => String(c.revision) === ref);
  return <div className="max-w-[60ch] space-y-3">
    <h3 className="font-semibold">{previous ? "Replace an entry" : "Add an entry"}</h3>
    <div className="grid gap-x-4 gap-y-3 @md:grid-cols-2">
      <Field label="Entry type">
        <select className="field" value={kind} onChange={e => setKind(e.target.value as KnowledgeEntry["kind"])}>
          {Object.entries(KIND).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </Field>
      <Field label="Save scope">
        <select className="field" disabled={!!previous} value={global ? "global" : "project"} onChange={e => setGlobal(e.target.value === "global")}>
          {project && <option value="project">{label(project)}</option>}<option value="global">All projects</option>
        </select>
      </Field>
    </div>
    <Field label="Confirmed knowledge"><textarea className="field resize-y" rows={3} autoFocus autoComplete="off" spellCheck={false}
      maxLength={2048} value={text} onChange={e => setText(e.target.value)} /></Field>
    <Field label="Evidence description"><input className="field" autoComplete="off" spellCheck={false}
      maxLength={512} value={evidence} onChange={e => setEvidence(e.target.value)} /></Field>
    {!!choices.length && <Field label="Supporting activity">
      <select className="field" value={ref} onChange={e => setRef(e.target.value)}>
        <option value="">None, only my own confirmation</option>
        {choices.map(c => <option key={c.id} value={c.revision}>{sourceName(c.latest.source)}, {formatStamp(c.latest.at)}: {c.latest.text}</option>)}
      </select>
    </Field>}
    {ref && !selected && <Notice tone="bad" className="mb-0">Activity changed. Choose the source again.</Notice>}
    <div className="flex flex-wrap gap-2.5">
      <Button disabled={busy || !text.trim() || !evidence.trim() || (!!ref && !selected)} onClick={() => change({
        type: "confirmKnowledge", replaces: previous?.id ?? null,
        entry: { id: crypto.randomUUID(), kind, projectId: global ? null : project, text, evidence, confirmed: true,
          sources: selected ? [{ id: selected.id, revision: selected.revision }] : [] },
      })}>{previous ? "Confirm replacement" : "Confirm entry"}</Button>
      <Button variant="ghost" onClick={cancel}>Cancel</Button>
    </div>
    {error && <Notice tone="bad" className="mb-0">Couldn't save. Check the source and try again.</Notice>}
  </div>;
}
