import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import type { SessionSummary } from "../../types";
import { dispatch, useContinuity, type Control, type KnowledgeEntry,
  type KnowledgeHit, type MemoryGoal, type Snapshot } from "../../lib/continuity/client";
import { buildMap } from "../../lib/continuity/projectMap";
import { memoryKey, memoryWork, projectFacts, proposeMemories } from "../../lib/continuity/projectMemory";
import { ErrorState, Field, Loading, Status } from "../ui";
import { AgentMemory } from "./AgentMemory";
import { MemoryPanel } from "./MemoryPanel";
import { PrivateGroup } from "./PrivateGroup";
import { useProjectScopes } from "./Resume";

type Props = { projectId?: string; projectPath?: string; sessions?: SessionSummary[] };

/** What the snapshot alone knows. How many there are and what is suggested is only read once it is opened. */
function kept({ knowledgeProjects, hasGlobalKnowledge }: Snapshot) {
  const n = knowledgeProjects?.length;
  if (!n) return hasGlobalKnowledge ? "Memories that hold for all projects." : "Nothing kept yet. Open it to see what Cipher suggests.";
  return `Memories for ${n} ${n === 1 ? "project" : "projects"}${hasGlobalKnowledge ? ", and some that hold for all projects" : ""}.`;
}

/** `panel`: where a page that shows only its link wants the open part to stand. */
export function ProjectMemory({ panel, ...props }: Props & { panel?: HTMLElement | null }) {
  const s = useContinuity();
  return (
    <PrivateGroup name="Project memory" about={props.projectId ? undefined : kept} panel={panel}
      warning={panel !== undefined && s && <ToReview key={`${props.projectId} ${s.policyRevision}`} {...props} s={s} />}>
      {(s) => <ScopePicker {...props} key={props.projectId} s={s} />}
    </PrivateGroup>
  );
}

/** How many saved memories of this project contradict each other or are old. Only what the user confirmed is read for it, no session. */
function ToReview({ s, ...props }: Props & { s: Snapshot }) {
  const id = useScopeNames({ s, ...props }).keys().next().value;
  const known = !!id && !!(s.knowledgeProjects?.includes(id) || s.hasGlobalKnowledge);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!known) return;
    let active = true;
    api.continuityLookup("", { projectId: id, crossProject: false, history: false }, s.policyRevision)
      .then(hits => { if (active) setN(proposeMemories([], [], hits.filter(e => !e.projectId || e.projectId === id), Date.now(), false, s.retentionDays).warnings.length); })
      .catch(() => {}); // the open part says what went wrong, and offers to try again
    return () => { active = false; };
  }, [known, id, s.policyRevision, s.retentionDays]);
  return n > 0 ? <Status tone="warn">{n} to review</Status> : null;
}

function useScopeNames({ s, ...props }: Props & { s: Snapshot }) {
  const { scope } = useProjectScopes({ s, ...props });
  const route = props.projectId;
  const projects = buildMap(s, Date.now()).projects;
  const names = new Map(projects.filter(p => !route || scope.has(p.id)).map(p => [p.id, p.name]));
  for (const id of s.knowledgeProjects ?? []) {
    if ((!route || scope.has(id)) && !names.has(id)) names.set(id, "Saved project " + id.slice(0, 8));
  }
  if (route && !names.size) names.set(route, "this project");
  return names;
}

function ScopePicker({ s, ...props }: Props & { s: Snapshot }) {
  const route = props.projectId;
  const names = useScopeNames({ s, ...props });
  const first = names.keys().next().value ?? "";
  // Keep focus fixed while the user is editing, even on a project switch.
  const [chosen, setChosen] = useState(first);
  const selected = names.has(chosen) || !chosen && !route ? chosen : first;
  const project = names.get(selected) ?? "all projects";
  return <>
    <div className="mb-7 flex flex-wrap items-end gap-x-6 gap-y-2 pt-1">
      {(!route || names.size > 1) && (
        <Field label="Memory scope" className="w-64 max-w-full">
          <select className="field" value={selected} onChange={e => setChosen(e.target.value)}>
            {!route && <option value="">All projects together</option>}
            {[...names].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
      )}
      <p className="max-w-[60ch] text-muted">
        Suggestions stay on this PC, and only what you save is kept.{" "}
        {selected ? "Memories for all projects are listed too. Your project brief takes precedence." :
          "Here only habits that repeat across projects are suggested."}
      </p>
    </div>
    <Workspace key={JSON.stringify([selected, s.policyRevision])} s={s} projectId={selected || null} project={project} />
  </>;
}

function Workspace({ s, projectId, project }: { s: Snapshot; projectId: string | null; project: string }) {
  const [entries, setEntries] = useState<KnowledgeHit[] | null>(null);
  const [goals, setGoals] = useState<MemoryGoal[]>([]);
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [sourceError, setSourceError] = useState(false);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [digests, setDigests] = useState(new Map<string, string>());
  const work = useMemo(() => memoryWork(s, projectId, Date.now()), [s, projectId]);
  const sessionKey = JSON.stringify(work.filter(c => ["claude", "antigravity", "codex"].includes(c.latest.source))
    .map(c => [c.id, c.revision]));
  useEffect(() => {
    let active = true;
    setFailed(false);
    api.continuityLookup("", { projectId, crossProject: false, history: false }, s.policyRevision)
      .then(hits => { if (active) setEntries(hits.filter(e => !e.projectId || e.projectId === projectId)); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [projectId, s.policyRevision, attempt]);

  useEffect(() => {
    let active = true;
    setSourceError(false);
    if (sessionKey === "[]") { setGoals([]); return; }
    api.memoryGoals(projectId, s.policyRevision)
      .then(rows => { if (active) setGoals(rows); })
      .catch(() => { if (active) { setSourceError(true); setGoals([]); } });
    return () => { active = false; };
  }, [projectId, s.policyRevision, sessionKey, attempt]);

  const { candidates, warnings, citations } = useMemo(() =>
    proposeMemories(work, goals, entries ?? [], Date.now(), !projectId, s.retentionDays),
    [work, goals, entries, projectId, s.retentionDays]);
  const ids = JSON.stringify(candidates.map(c => c.id));
  useEffect(() => {
    let active = true;
    const keys: string[] = JSON.parse(ids);
    Promise.all(keys.map(async id => [id, await memoryKey(id)] as const))
      .then(pairs => { if (active) setDigests(new Map(pairs)); })
      .catch(() => { if (active) setError({ id: "", text: "Couldn't prepare the suggestions." }); });
    return () => { active = false; };
  }, [ids]);
  const visible = candidates.filter(c => digests.has(c.id) && !s.dismissedMemories?.includes(digests.get(c.id)!));
  const flagged = new Set(warnings.flatMap(w => w.otherId ? [w.id, w.otherId] : [w.id]));

  // `at` is the entry that shows what went wrong.
  async function change(at: string, action: Control) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await dispatch(action); }
    catch { setError({ id: at, text: "Couldn't update the memory. Check the latest evidence and try again." }); }
    finally { setBusy(false); }
  }
  const save = (at: string, entry: Omit<KnowledgeEntry, "id">, replaces: string | null = null) =>
    change(at, { type: "confirmKnowledge", entry: { ...entry, confirmed: true, id: crypto.randomUUID() }, replaces });
  const again = () => retry(n => n + 1);
  if (failed) return <ErrorState message="Couldn't load private memories." onRetry={again} />;
  if (!entries) return <Loading label="Loading private memories…" />;
  const available = entries.filter(e => e.sources.every(ref => s.sources[ref.source]?.enabled && !s.sources[ref.source]?.needsReview));
  return (
    <MemoryPanel project={project} busy={busy} error={error} entries={entries} warnings={warnings} candidates={visible}
      onReread={sourceError ? again : undefined}
      facts={projectId ? projectFacts(work, s.recommendation.current?.id, goals) : null}
      onSave={(candidate, text) => save(candidate.id, { projectId, kind: candidate.kind, text, evidence: candidate.evidence, sources: citations(candidate) })}
      onDismiss={candidate => change(candidate.id, { type: "dismissMemory", key: digests.get(candidate.id)! })}
      onRestore={s.dismissedMemories?.length ? () => change("", { type: "restoreMemories" }) : undefined}
      onAdd={(kind, text, evidence) => save("add", { projectId, kind, text, evidence, sources: [] })}
      onReplace={(e, text, evidence) => save(e.id, { projectId: e.projectId, kind: e.kind, text, evidence, sources: [] }, e.id)}
      onForget={e => change(e.id, { type: "forgetKnowledge", id: e.id })}
      onLeave={() => setError(e => e?.id ? null : e)}>
      {available.length !== entries.length && <Status tone="warn">Memories from disabled sources can't be shared.</Status>}
      <AgentMemory entries={available} projectId={projectId} policyRevision={s.policyRevision} flagged={flagged} />
    </MemoryPanel>
  );
}
