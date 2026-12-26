// Every project the private history knows, as a street. What stands on it is worked out in lib/continuity/knowledgeGraph.ts and
// lib/mapCity.ts, the picture is components/MapCity.tsx; this page has the search, the choices, and the notes on the chosen project.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Hero, Page } from "../components/Layout";
import { MapCity, MapKey, type House } from "../components/MapCity";
import { Evidence, sourceName, When } from "../components/continuity/parts";
import { connected, lastKnown, savedStep, stoppingPoint } from "../components/continuity/PrivateAsk";
import { useProjectScopes } from "../components/continuity/Resume";
import { Button, Choice, cn, ErrorState, Field, focusGroup, Loading, Notice, PathLine, Press, Section, Status, Switch } from "../components/ui";
import { useCity } from "../lib/cityData";
import { continuity, dispatch, isContinuityDesktop, useContinuity, useContinuityNotice, type Checkpoint, type GraphHistory, type ProjectMatch, type Snapshot } from "../lib/continuity/client";
import { attention, neighbor, workState, type Connection, type Project } from "../lib/continuity/projectMap";
import { collectPoints, kinds, knowledge, owners, plural, projectEdges, projectNodes, type Dependency, type GraphEdge, type Item, type Kind } from "../lib/continuity/knowledgeGraph";
import { useNow } from "../lib/day";
import { fmtTime } from "../lib/deck";
import { frontOf, homesOf, pageOf, sessionsBefore } from "../lib/mapCity";

const ONE: Record<Kind, string> = { task: "task", file: "file", conversation: "conversation", decision: "decision", person: "person" };
const SESSIONS = ["claude", "codex", "antigravity"];

const match = (c: Checkpoint, q: string) =>
  [c.goal, c.outcome, c.action, c.latest, c.blocker].some(f => f?.text.toLowerCase().includes(q)) ||
  [c.latest.source, sourceName(c.latest.source)].some(name => name.toLowerCase().includes(q));

export default function ProjectMap() {
  const s = useContinuity();
  const notice = useContinuityNotice();
  if (s) return <WorkspaceMap s={s} />;
  return <Page>
    <Hero><MapCity /></Hero>
    {notice ? <ErrorState message={notice} onRetry={() => void continuity.read()} /> : <Loading label="Loading projects…" />}
  </Page>;
}

function useMatches(s: Snapshot) {
  const key = s.aiLinks && !s.paused ? s.matchKey : null;
  const [result, setResult] = useState<{key:string; matches?: ProjectMatch[]}>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setResult(undefined);
    if (!key) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api.projectMatches(key).then(matches => {
        if (active) setResult({key,matches});
      }, () => { if (active) setResult({key}); });
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [key, attempt]);
  const current = key && result?.key === key ? result : undefined;
  return { matches: current?.matches, retry: () => retry(n => n+1),
    loading: !!key && !current, failed: !!current && !current.matches };
}

function useHistory(s: Snapshot) {
  const revision = s.policyRevision;
  const key = !s.paused && isContinuityDesktop() ? JSON.stringify([revision,
    s.checkpoints.map(c => [c.id,c.revision])]) : "";
  const [result, setResult] = useState<{key:string; value?:GraphHistory}>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    if (key) api.graphHistory(revision).then(value => {
      if (active) setResult({key,value});
    }, () => { if (active) setResult({key}); });
    return () => { active = false; };
  },[key,revision,attempt]);
  const current = key && result?.key === key ? result : undefined;
  return { value:current?.value, failed:!!current && !current.value, retry:()=>retry(n=>n+1) };
}

export function WorkspaceMap({ s }: { s: Snapshot }) {
  const { links } = useProjectScopes({s});
  const notice = useContinuityNotice();
  const city = useCity(), clock = useNow().getTime();
  const [chosen, choose] = useState("");
  const [query, search] = useState("");
  const [nearby, setNearby] = useState(false);
  const [savedOnly, setSavedOnly] = useState(false);
  const [beside, setBeside] = useState(false);
  const [layer, setLayer] = useState<Kind | "all">("all");
  const [detail, open] = useState("");
  const [cursor, scrub] = useState<number>();
  const history = useHistory(s);
  const data = useMemo(() => collectPoints(s,history.value,Date.now()),[s,history.value]);
  const ticks = data.ticks;
  const at = cursor != null && ticks.length ? Math.max(ticks[0], cursor) : undefined;
  const live = at == null;
  const now = Date.now();
  const ai = useMatches(s);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function toggleAI(enabled: boolean) {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try { await dispatch({type:"aiLinks", enabled}); }
    catch { setFailed(true); }
    finally { setPending(false); }
  }
  const today = useMemo(() => knowledge(s,data,Date.now(),ai.matches),[s,data,ai.matches]);
  const graph = useMemo(() => {
    if (at == null) return today;
    // In the past every project keeps its house, also one of which nothing was recorded by then.
    const then = knowledge(s,data,Date.now(),undefined,at);
    return {...then, projects: today.projects.map(p => then.projects.find(q => q.id===p.id) ?? {...p,work:[],current:false,recommended:false})};
  },[s,data,at,today]);
  const {projects,connections,resources,dependencies} = graph;
  const saved = live && savedOnly;
  const count = connections.filter(e => e.ai).length;
  const q = query.trim().toLowerCase();
  const filtered = resources.filter(item => (layer==="all" || item.kind===layer) &&
    (!q || item.label.toLowerCase().includes(q) || item.evidence.some(e=>e.text.toLowerCase().includes(q))));
  const hits = new Set(filtered.flatMap(owners));
  const matches = projects.filter(p => hits.has(p.id) || ((layer==="all" || saved) &&
    (!q || p.name.toLowerCase().includes(q) || p.work.some(c => match(c,q)))));

  // Which sessions belong to which house. Without a known session it is the smallest one, and dark.
  const homes = useMemo(() => homesOf(today.projects, city.projects ?? [], links), [today, city.projects, links]);
  const lots = useMemo(() => today.projects.map(p => {
    const known = homes.get(p.id) ?? [], marks = city.lots.filter(l => known.some(k => k.id===l.id));
    return { id: p.id, name: p.name, all: known.reduce((n,k) => n+k.sessionCount,0), lit: sessionsBefore(known,clock),
      needs: marks.reduce((n,l) => n+l.needs,0), running: marks.some(l => l.running) };
  }), [today, homes, city.lots, clock]);
  const linked = useMemo(() => projectEdges(today,false), [today]);
  const busy = useMemo(() => new Set([...linked.flatMap(e => [e.from,e.to]), ...today.projects.filter(p => p.work.some(c => !c.done)).map(p => p.id)]), [linked, today]);
  const base = useMemo(() => frontOf(lots, l => busy.has(l.id)), [lots, busy]);
  // A match that already has its house comes first, so nothing moves while you type.
  const selected = matches.find(p => p.id === chosen) ?? matches.find(p => base.front.some(l => l.id===p.id)) ?? matches[0];
  const hidden = !!selected && !base.front.some(l => l.id===selected.id);
  const { front, behind } = useMemo(() => hidden ? frontOf(lots, l => busy.has(l.id), selected.id) : base, [hidden, hidden && selected.id, lots, busy, base]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownLinks = connections.filter(e => e.saved || !saved);
  const related = shownLinks.filter(e => selected && neighbor(e, selected.id));
  const edges = useMemo(() => projectEdges(graph,saved), [graph, saved]);
  const neighbors = new Set(edges.flatMap(e=> e.from===selected?.id ? [e.to] : e.to===selected?.id ? [e.from] : []));
  const visible = matches.filter(p => !nearby || p.id===selected.id || neighbors.has(p.id));
  const stuck = selected?.work.filter(attention).length;
  const recorded = live ? [] : graph.points.filter(p=>data.work.get(p.checkpoint)?.projectId===selected?.id).slice(0,40);
  const belonging = saved ? [] : filtered.filter(item=>owners(item).includes(selected?.id));
  const item = belonging.find(r=>r.id===detail);
  const sharing = item && owners(item).length>1 ? owners(item).join("\n") : "";
  const shown = visible.map(p => p.id).join("\n");
  const drawn = useMemo(() => { const ids = new Set(shown.split("\n")); return edges.filter(e => ids.has(e.from) && ids.has(e.to)); }, [edges, shown]);
  const lit = useMemo(() => {
    const ids = sharing.split("\n");
    return (e: GraphEdge) => sharing ? ids.includes(e.from) && ids.includes(e.to) : e.from===selected?.id || e.to===selected?.id;
  }, [sharing, selected?.id]);
  const houses = useMemo(() => {
    const ids = new Set(shown.split("\n"));
    return new Map(projectNodes(projects).map((n): [string, House] => {
      const many = layer==="all" ? 0 : resources.filter(r => r.kind===layer && owners(r).includes(n.id)).length;
      return [n.id, { ...n, off: !ids.has(n.id), past: at==null ? undefined : sessionsBefore(homes.get(n.id),at),
        note: layer==="all" ? `${n.count} open` : `${many || "no"} ${many===1 ? ONE[layer] : plural[layer].toLowerCase()}` }];
    }));
  }, [projects, resources, layer, shown, at, homes]);
  const pairs = useMemo(() => beside ? linked.filter(e => e.kind!=="timing").map(e => [e.from,e.to] as const) : undefined, [beside, linked]);

  function visit(id:string) { choose(id); search(""); open(""); setLayer("all"); }
  // A dark house is chosen from outside the search: then all work is shown again.
  function pick(id:string) { if (!matches.some(p => p.id===id)) return visit(id); choose(id); open(""); }
  function move(value:number) { scrub(ticks[value]); open(""); }

  const field = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  function show(id:string) {
    open(id);
    // Under other columns the notes can be out of sight.
    requestAnimationFrame(() => { notes.current?.querySelector("section")?.scrollIntoView({ block: "nearest" }); });
  }
  function back() {
    list.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus();
    open("");
  }
  // What was pressed can be gone after the next change. Then its group takes the focus, or the name of what is chosen.
  const last = useRef<[pressed: Element, group: Element | null]>();
  useEffect(() => {
    if (!last.current || last.current[0].isConnected) return;
    const group = last.current[1];
    last.current = undefined;
    if (document.activeElement !== document.body) return;
    if (group?.isConnected) focusGroup(group);
    else (picker.current ?? field.current)?.focus({ preventScroll: true });
  });

  const nothing = live && !projects.length;
  const total = `${projects.length} ${projects.length === 1 ? "project" : "projects"}`;
  const known = selected ? homes.get(selected.id) ?? [] : [];
  const own = selected && pageOf(selected, known, links);
  const path = selected?.path ?? own?.path;
  const needs = live && lots.find(l => l.id===selected?.id)?.needs;
  const recent = sessionsBefore(known, at ?? clock), sessions = known.reduce((n,k) => n+k.sessionCount,0);
  const work = selected ? selected.work.slice().sort((a,b) => q ? Number(match(b,q))-Number(match(a,q)) : 0) : [];
  return <Page fill>
    <div className="contents" onFocus={e => { last.current = [e.target, e.target.closest("section")]; }}>
      <Hero>
        <MapCity lots={front} houses={houses} behind={behind} sessions={{ loading: city.loading && !city.projects, error: city.projects ? null : city.error, reload: city.reload }}
          edges={drawn} lit={lit} links={pairs} chosen={selected?.id} onPick={pick} time={ticks.length ? { ticks, at, now, move } : undefined}>
          {!nothing && <>
            <div className="map-search field-box">
              <input ref={field} aria-label="Search projects and work" placeholder="Search projects and work" value={query}
                autoComplete="off" spellCheck={false} onChange={e => { search(e.target.value); open(""); }} />
              <span role="status" className={visible.length < projects.length ? undefined : "sr-only"}>{visible.length < projects.length && `${visible.length} of `}{total}</span>
              {query && <button type="button" aria-label="Clear search" title="Clear search" onClick={() => { search(""); field.current?.focus(); }}><X /></button>}
            </div>
            <Choice label="Kinds of work" className="map-kinds" value={layer} onChange={kind => { setLayer(kind); setSavedOnly(false); open(""); }}
              options={(["all",...kinds] as const).map(kind => ({ value: kind, label: kind==="all" ? "All work" :
                <>{plural[kind]} <small>{resources.filter(r=>r.kind===kind).length}</small></> }))} />
          </>}
        </MapCity>
      </Hero>
      {notice && <div role="status"><Notice tone="warn">{notice}</Notice></div>}
      {history.failed && <div role="status"><Notice tone="warn">Couldn't load earlier activity. <button type="button" className="link" onClick={history.retry}>Try again</button></Notice></div>}
      {s.paused && <Notice tone="warn">Collection paused. Showing saved handoffs and links.</Notice>}
      {!selected ? <p className="map-only">
        {projects.length ? <>No matching projects or work{history.value?.limited && " in this sample of recent activity"}. <Button className="ml-3" onClick={() => visit("")}>Show all work</Button></> :
          <>Choose project folders or turn on session history in{" "}
            <Link className="link" to="/settings?tab=general">Workspace continuity</Link> to start your map. It is private to this PC.</>}
      </p> : <div className="map">
        <div className="chosen">
          <section aria-label="Selected project">
            <h2 className={cn("selectable", selected.name.length > 45 && "long")}>{selected.name}</h2>
            <div className="where">
              <span className="go"><span aria-hidden="true">Go to project</span>
                <select ref={picker} aria-label="Go to project" value={selected.id} onChange={e => visit(e.target.value)}>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select></span>
              {path && <span title={path} className="min-w-0"><PathLine path={path} /></span>}
            </div>
            <ul className="map-facts">
              {!!known.length && <li>{live ? <>{sessions} {sessions===1 ? "session" : "sessions"}, {recent} in the last 7 days</> :
                <>{recent} {recent===1 ? "session" : "sessions"} in the 7 days before</>}</li>}
              <li>{selected.work.filter(c=>!c.done).length} open</li>
              {!!needs && <li><b className="needs">{needs}</b>{needs===1 ? "needs" : "need"} you</li>}
              {!!stuck && <li><Status tone="warn">{stuck} blocked or waiting</Status></li>}
            </ul>
            {live && !work.length && <p className="mt-4 text-muted">No handoffs yet. New activity in this folder will appear here.</p>}
            {live && work[0] && <Lead s={s} c={work[0]} link={links.get(work[0].id)} now={now} />}
            {(own || (live && work[0])) && <div className="acts-row">
              {own && <Link to={`/projects/${encodeURIComponent(own.id)}`} className="btn btn-main btn-lg">Open project</Link>}
              {live && work[0] && <Open s={s} c={work[0]} link={links.get(work[0].id)} />}
            </div>}
            {live && work[0] && <div className="map-lead after selectable"><Handoff s={s} c={work[0]} goal={work[0].goal?.text || work[0].latest.text} /></div>}
          </section>
          {!live ? <Section title="Recorded activity">
            {recorded.length ? <ul className="grid gap-2.5 pt-1">
              {recorded.map((p,i) =>
                <li key={i}><p className="max-w-[60ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{p.text}</p><p className="text-xs text-muted">{sourceName(p.source)}, <When at={p.at} /></p></li>)}
            </ul> : <p className="py-1 text-muted">No activity recorded here up to this time.</p>}
          </Section> : work.length>1 && <Section title="Work history">
            {work.slice(1).map(c => <details key={c.id} className="map-entry">
              <summary>
                <span className="title">{c.goal?.text || c.latest.text}</span>
                <span className="block text-xs text-muted">{attention(c) ? <Status tone="warn">{workState(c,now)}</Status> : workState(c,now)}, {sourceName(c.latest.source)}, <When at={c.latest.at} /></span>
              </summary>
              <div className="selectable grid gap-1.5 pb-3">
                <Handoff s={s} c={c} />
                <Open s={s} c={c} link={links.get(c.id)} />
              </div>
            </details>)}
          </Section>}
        </div>
        <div className="work" ref={list}>
          <Section title="Linked work">
            {!belonging.length && <p className="py-1.5 text-sm text-muted">{saved ? "Hidden by Saved links only." : q || layer!=="all" ? "Nothing here matches." : "Nothing linked yet."}</p>}
            {kinds.map(kind => {
              const items = belonging.filter(r=>r.kind===kind);
              return !!items.length && <details key={kind+selected.id} open={layer===kind || !!q || undefined}>
                <summary className="line">{plural[kind]} <span className="num">{items.length}</span><svg viewBox="0 0 7 12" aria-hidden="true"><path d="M1 1l5 5-5 5" /></svg></summary>
                <ul>
                  {items.map(r => <li key={r.id}><button type="button" className="row" aria-pressed={r.id===item?.id} title={r.label} onClick={() => show(r.id)}>
                    <span className="min-w-0"><span className="line-clamp-2">{r.label}</span>{owners(r).length>1 && <span className="block text-xs text-muted">Shared</span>}</span></button></li>)}
                </ul>
              </details>;
            })}
          </Section>
        </div>
        <div className="links" ref={notes}>
          {item ? <ItemNotes key={item.id} item={item} projects={projects} visit={visit} back={back}
            source={e => { const link = live && e.checkpoint && links.get(e.checkpoint); return link && s.sources[e.source]?.status==="fresh" ? link.to : null; }} /> :
          <Connections key={selected.id} project={selected} projects={projects} edges={related} visit={visit} paused={s.paused}
            dependencies={dependencies.filter(d=>(!saved || d.saved) && [d.from,d.to].includes(selected.id))}
            live={live} hidden={live && s.aiLinks && !saved ? s.hiddenMatches : undefined}
            right={<>
              <Switch label="Focus on neighbors" checked={nearby} onChange={setNearby} />
              <Switch label="AI links" checked={!!s.aiLinks} disabled={!live || (s.paused && !s.aiLinks)} onChange={toggleAI} describedBy="map-ai"
                title="Compare up to seven days of short Codex, Claude and Antigravity excerpts with all-minilm in local Ollama while this map is open." />
            </>}>
            <div className="more">
              <Switch label="Saved links only" checked={saved} disabled={!live} onChange={on => { setSavedOnly(on); open(""); }} />
              <Switch label="Linked projects side by side" checked={beside} onChange={setBeside} />
            </div>
            <p id="map-ai" role="status" className="mt-1 mb-2.5 text-sm text-muted">
              {!live ? "The past shows what was recorded. Live suggestions and saved links are hidden." :
               failed ? <Status tone="bad">Couldn't change AI links. Try again.</Status> :
               !s.aiLinks ? "AI links compare recent Codex, Claude and Antigravity excerpts using all-minilm in local Ollama." :
               s.paused ? "AI links are paused." :
               ai.failed ? <Status tone="warn">AI links unavailable. Check that Ollama has all-minilm and cloud features are disabled.{" "}
                 <button type="button" className="link" onClick={ai.retry}>Try again</button></Status> :
               ai.loading ? "Comparing recent work on this PC…" :
               !s.matchKey ? "AI links need recent session work in at least two projects." :
               count ? `${count} AI ${count === 1 ? "link" : "links"} across the map, ${savedOnly ? "hidden by Saved links only" : "based on similar work in the last 7 days"}.` :
               "No new strong AI matches in the last 7 days."}
            </p>
          </Connections>}
          <MapKey houses={[...houses.values()].filter(h => front.some(l => l.id===h.id))} edges={drawn}>
            {history.value?.limited && <li>A sample of recent activity.</li>}
            <li>Private to this PC.</li>
          </MapKey>
        </div>
      </div>}
    </div>
  </Page>;
}

type Route = { to: string; sessionId?: string } | null | undefined;

/** What the chosen project is about: where that comes from, and the goal in big letters. */
function Lead({ s, c, link, now }: { s: Snapshot; c: Checkpoint; link: Route; now: number }) {
  const goal = c.goal?.text || c.latest.text, state = workState(c,now);
  return <div className="map-lead selectable">
    <p className="about">{s.recommendation.current?.id === c.id ? "Working on" : s.recommendation.suggested?.id === c.id ? "Recommended next" : c.done ? "Last done" : "Latest handoff"}: {sourceName(c.latest.source)}{link?.sessionId && SESSIONS.includes(c.latest.source) && " session"}, <When at={c.latest.at} />
      {attention(c) ? <>, <Status tone="warn">{state}</Status></> : state!=="Open" && state!=="Done" && `, ${state.toLowerCase()}`}</p>
    <h3 className={cn(goal.length > 160 && "long")}>{goal}</h3>
  </div>;
}

/** Where a piece of work stopped, what holds it up, and its next step. */
function Handoff({ s, c, goal }: { s: Snapshot; c: Checkpoint; goal?: string }) {
  const suggested = s.recommendation.suggested?.id === c.id ? s.recommendation.suggested : null;
  const stopped = stoppingPoint(c);
  return <>
    {lastKnown(s,c,suggested) && <Status tone="warn">Last known. Check the source before continuing.</Status>}
    {c.conflict && <Status tone="warn">New evidence conflicts with your correction.</Status>}
    {stopped !== goal && <p className="max-w-[60ch] whitespace-pre-wrap text-muted">{stopped}</p>}
    {c.blocker && !c.waiting && <Status tone="warn">{c.blocker.text}</Status>}
    {!c.done && <p className="max-w-[60ch] whitespace-pre-wrap"><span className="text-muted">{suggested ? "Recommended next" : "Next"}: </span>{suggested?.label ?? savedStep(c)}</p>}
  </>;
}

const Open = ({ s, c, link }: { s: Snapshot; c: Checkpoint; link: Route }) =>
  link && connected(s,c) ? <p><Link to={link.to} className="link">{link.sessionId ? "Open session" : "Open mission"}</Link></p> : null;

/** One task, file, conversation, decision or person: what it rests on. */
function ItemNotes({ item, projects, visit, back, source }: { item: Item; projects: Project[]; visit: (id: string) => void; back: () => void; source: (e: Item["evidence"][number]) => string | null }) {
  return <Section title={plural[item.kind]} right={<button type="button" className="link" onClick={back}>Back to the project</button>}>
    <h3 className={cn("selectable pt-1 [overflow-wrap:anywhere]", item.label.length < 70 && "text-lg")}>{item.label}</h3>
    <Evidence items={item.evidence.map((e): { label: ReactNode; text: ReactNode; at: number } => {
      const to = source(e), text = e.text !== item.label && e.text;
      return { at: e.at, label: <><button type="button" className="link" onClick={() => visit(e.project)}>{projects.find(p=>p.id===e.project)?.name}</button>, {sourceName(e.source)}</>,
        text: <>{text}{to && <>{text && <br />}<Link className="link" to={to}>View source</Link></>}</> };
    })} />
  </Section>;
}

/** What the chosen project is linked with. `right` and `children` are the switches that say what counts as a link. */
function Connections({ project, projects, edges, visit, paused, hidden, dependencies, live, right, children }: {
  right: ReactNode; children: ReactNode;
  dependencies: Dependency[]; live:boolean;
  hidden?: [string,string][];
  project: Project; projects: Project[]; edges: Connection[]; visit: (id: string) => void; paused: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState("");
  const [directed, setDirected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const byId = new Map(projects.map(p => [p.id, p]));
  const muted = projects.filter(p => p.id !== project.id &&
    hidden?.some(pair => pair.includes(project.id) && pair.includes(p.id)));
  const candidates = projects.filter(p => p.id !== project.id && (directed
    ? !dependencies.some(d=>d.saved && d.from===project.id && d.to===p.id)
    : !edges.some(e => e.saved && neighbor(e, project.id) === p.id)));
  async function dependency(from:string,to:string,linked:boolean) {
    setBusy(true);
    setError(false);
    try {
      await dispatch({type:"projectDependency",project:from,requires:to,linked});
      setTarget("");
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  async function change(b: string, linked: boolean, hide = false) {
    setBusy(true);
    setError(false);
    try {
      await dispatch(hide ? { type: "hideMatch", a: project.id, b, hidden: linked } :
        { type: "projectLink", a: project.id, b, linked });
      setTarget("");
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  const row = (key: string, other: Project, action: ReactNode, says: ReactNode, children?: ReactNode) => <li key={key}>
    <button type="button" className="row-link" onClick={() => visit(other.id)}>{other.name}</button>
    <p>{says}</p>
    <div>{action}</div>
    {children && <div className="why">{children}</div>}
  </li>;
  return <Section title="Connections" right={right}>
    {children}
    {!edges.length && !dependencies.length && <p className="py-1.5 text-muted">No direct project links in this view.</p>}
    <ul className="map-links">
      {dependencies.map(d => {
        const outgoing = d.from===project.id;
        const other = byId.get(outgoing?d.to:d.from)!;
        return row(JSON.stringify([d.from,d.to]), other, live && <Press type="button" className="link" disabled={busy || (paused && !d.saved)}
          title={d.saved ? "Remove dependency" : "Confirm dependency"} aria-label={d.saved ? `Unlink ${other.name}, remove dependency` : `Confirm dependency, ${other.name}`}
          onClick={() => dependency(d.from,d.to,!d.saved)}>{d.saved ? "Unlink" : "Confirm"}</Press>,
          <>{outgoing ? "This project" : "It"} {d.saved ? "depends" : "may depend"} on {outgoing ? "it" : "this project"}</>,
          d.evidence && <p className="selectable max-w-[60ch] [overflow-wrap:anywhere]">{d.evidence.text}</p>);
      })}
      {edges.map(e => {
        const other = byId.get(neighbor(e, project.id)!)!;
        const times = e.lastPair;
        const ai = e.ai;
        const first = ai?.a === project.id ? 0 : 1;
        return row(other.id, other, live && <Press type="button" className="link" disabled={busy || (paused && !e.saved)}
          title={e.saved ? "Remove saved link" : "Save link"} aria-label={(e.saved ? "Unlink " : "Link ") + other.name}
          onClick={() => change(other.id,!e.saved)}>{e.saved ? "Unlink" : "Link"}</Press>,
          <>{e.saved ? "Saved link" : ai ? "AI match" : "Worked on within 1 hour"}
            {times && <>, {Math.ceil((times[1]-times[0])/60000)} min apart<br /><small><When at={times[0]} /> to {new Date(times[0]).toDateString() === new Date(times[1]).toDateString() ? fmtTime(new Date(times[1])) : <When at={times[1]} />}</small></>}</>,
          ai && <details>
            <summary className="py-1">Why this match?</summary>
            {ai.feedback && <p className="text-muted">Ranked {ai.feedback==="boosted" ? "higher after similar saved links" : "lower after similar hidden matches"}.</p>}
            <Evidence items={[{ label: project.name, text: ai.excerpts[first] }, { label: other.name, text: ai.excerpts[1-first] }]} />
            <Press type="button" className="link mt-2 mb-1" disabled={busy} onClick={() => change(other.id,true,true)}>Hide AI match</Press>
          </details>);
      })}
    </ul>
    {error && <Notice tone="bad" className="mt-3 mb-0">Couldn't save the link. Check the latest projects and try again.</Notice>}
    {live && !paused && projects.length>1 && <>
      <Button className="mt-3" aria-expanded={adding} onClick={() => setAdding(!adding)}>Link another project</Button>
      {adding && <div className="grid max-w-[340px] gap-2.5 pt-3">
        <Field label="Relationship type">
          <select className="field" value={directed ? "depends" : "link"} onChange={e => { setDirected(e.target.value==="depends"); setTarget(""); }}>
            <option value="link">Related to</option>
            <option value="depends">Depends on</option>
          </select>
        </Field>
        <Field label="Project to link">
          <select className="field" disabled={busy} value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">Choose a project</option>
            {candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Button className="justify-self-start" disabled={busy || !candidates.some(p => p.id === target)} onClick={() => directed ? dependency(project.id,target,true) : change(target,true)}>Link</Button>
      </div>}
    </>}
    {muted.length > 0 && <details className="pt-3"><summary className="py-1">Hidden AI matches ({muted.length})</summary>
      <ul className="grid gap-2 pt-0.5 pb-2 pl-4">
        {muted.map(p => <li key={p.id}><Press type="button" className="link" disabled={busy} onClick={() => change(p.id,false,true)}>Restore {p.name}</Press></li>)}
      </ul>
    </details>}
  </Section>;
}
