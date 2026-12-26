import type { Checkpoint, Fact, GraphHistory, GraphPoint, ProjectMatch, Snapshot } from "./client";
import { attention, buildMap, type Project } from "./projectMap";

export type GraphNode = {
  id: string;
  kind: "project" | "task" | "file" | "conversation" | "decision" | "person";
  label: string;
  count?: number;
  attention?: boolean;
  current?: boolean;
};
// `depends`: `from` depends on `to`; the arrow points at `to`.
export type GraphEdge = {
  from: string;
  to: string;
  kind: "saved" | "ai" | "timing" | "shared" | "depends";
  label?: string;
};

export const kinds = ["task","file","conversation","decision","person"] as const;
export type Kind = typeof kinds[number];
export const plural: Record<Kind,string> = {
  task:"Tasks", file:"Files", conversation:"Conversations", decision:"Decisions", person:"People",
};
export type Evidence = { project: string; at: number; source: string; text: string; checkpoint?: string };
export type Item = GraphNode & {kind: Kind; evidence: Evidence[]};
export type Dependency = { from: string; to: string; saved: boolean; evidence?: Evidence };
const sessions = new Set(["codex","claude","antigravity"]);
const day = 86_400_000;
const normalize = (name: string) => name.trim().toLowerCase().replaceAll("\\","/").replace(/^\/\/\?\//,"");
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}_-]+/gu)?.join(" ") ?? "";
function named(projects: Project[], text: string) {
  const title = " " + words(text) + " ";
  return projects.filter(p => {
    const key = words(p.name);
    return key.length >= 4 && title.includes(" " + key + " ");
  });
}

export function collectPoints(s: Snapshot, history: GraphHistory | undefined, now: number) {
  const work = new Map(s.checkpoints.filter(c => c.projectId && !c.dismissed).map(c => [c.id,c]));
  const points: GraphPoint[] = [];
  const seen = new Set<string>();
  const start = now - Math.min(30,s.retentionDays)*day;
  function add(p: GraphPoint) {
    if (p.at < start || p.at > now || !work.has(p.checkpoint) || s.paused ||
        !(s.sources[p.source]?.enabled || p.source === "user")) return;
    const key = JSON.stringify([p.checkpoint,p.kind,p.at,p.text.slice(0,160)]);
    if (seen.has(key)) return;
    seen.add(key);
    points.push(p);
  }
  for (const p of history?.points ?? []) add(p);
  for (const c of work.values()) {
    for (const f of [c.latest,c.goal,c.outcome,c.unfinished,c.blocker]) {
      if (f && f.provenance !== "inferred") add({ ...f, checkpoint:c.id });
    }
  }
  const decisions = s.paused ? [] : history?.decisions.filter(d => d.kind === "decision" && d.projectId &&
    d.at <= now && d.sources.every(src => work.get(src.id)?.projectId === d.projectId && s.sources[src.source]?.enabled)) ?? [];
  const ticks = [...new Set([...points.map(p => p.at), ...decisions.filter(d => d.at >= start).map(d => d.at)])].sort((a,b) => a-b);
  points.sort((a,b) => b.at-a.at);
  return {points,decisions,ticks,work};
}

// Replay only observations available by the cutoff. Today’s corrections,
// session routes, manual links and AI evidence cannot be backdated.
function asOf(s: Snapshot, points: GraphPoint[], at: number) {
  const checkpoints: Checkpoint[] = [];
  const groups = new Map<string, GraphPoint[]>();
  for (const p of points) {
    if (!groups.has(p.checkpoint)) groups.set(p.checkpoint,[]);
    groups.get(p.checkpoint)!.push(p);
  }
  for (const c of s.checkpoints) {
    const events = groups.get(c.id);
    if (!events) continue;
    const read = (p: GraphPoint): Fact => ({text:p.text, source:p.source, at:p.at, kind:p.kind,
      localRef:"", confidence:"high", provenance:"observed"});
    const get = (...kinds: string[]) => {
      const p = events.find(e => kinds.includes(e.kind));
      return p ? read(p) : null;
    };
    const latest = read(events[0]);
    const goal = get("user","goal"), outcome = get("answer","failed","accepted");
    const unfinished = get("plan","review","correction");
    checkpoints.push({ ...c, latest, goal, outcome, unfinished, action:unfinished ?? latest,
      blocker:outcome?.kind === "failed" ? outcome : null, done:latest.kind === "accepted",
      lastUserAt:get("user")?.at ?? null, waiting:false, pinned:false, conflict:false, laterUntil:null });
  }
  return buildMap({...s,checkpoints,roots:s.roots.filter(r => checkpoints.some(c => c.projectId === r.id)),
    projectLinks:[], aiLinks:false, recommendation:{...s.recommendation,current:null,suggested:null}},at);
}

export function knowledge(s: Snapshot, data: ReturnType<typeof collectPoints>, now: number,
                          ai: ProjectMatch[] = [], at?: number) {
  const points = at == null ? data.points : data.points.filter(p => p.at <= at);
  const {projects,connections} = at == null ? buildMap(s,now,ai) : asOf(s,points,at);
  const index = new Map(projects.map(p => [p.id,p]));
  const items = new Map<string,Item>();
  const deps = new Map<string,Dependency>();
  function add(kind: Kind, key: string, label: string, e: Evidence) {
    if (!index.has(e.project) || !label.trim()) return;
    const id = JSON.stringify([kind,key]);
    const item: Item = items.get(id) ?? {id,kind,label,evidence:[]};
    if (!item.evidence.some(old => old.project === e.project && old.text === e.text)) item.evidence.push(e);
    items.set(id,item);
  }
  function dep(from:string,to:string,evidence?:Evidence) {
    if (from===to || !index.has(from) || !index.has(to)) return;
    const id = JSON.stringify([from,to]);
    if (!deps.has(id)) deps.set(id,{from,to,saved:!evidence,evidence});
  }
  if (at == null) for (const [from,to] of s.dependencies ?? []) dep(from,to);
  function references(e: Evidence) {
    for (const m of e.text.matchAll(/(?:^|[\s(])@([\p{L}][\p{L}\p{N}_.-]{1,38})(?=$|[\s,:;!?)])/gu)) {
      const handle = m[1].replace(/[.-]+$/,"");
      if (!["all","here","everyone","channel"].includes(handle.toLowerCase())) add("person",handle.toLowerCase(),"@"+handle,e);
    }
    const clause = /(?:^|[.!?;\n]\s*)(?:this (?:project|task) |we |it )?(?:is )?(?:depends? on|blocked by|requires|waiting (?:for|on))\s*:?\s+([^.!?;\n]+)/gi;
    for (const m of e.text.matchAll(clause)) {
      const targets = named(projects,m[1]);
      if (targets.length === 1) dep(e.project,targets[0].id,e);
    }
  }
  const files = new Map<string,string>();
  const textEvidence: Evidence[] = [];
  for (const p of points) {
    const c = data.work.get(p.checkpoint)!;
    const project = c.projectId!;
    const e: Evidence = {project,source:p.source,at:p.at,text:p.text,checkpoint:c.id};
    if (p.source === "files" && p.kind === "save" || (p.source === "foreground" && p.kind === "focus")) {
      const label = p.text.replace(/^Saved |^Active document in .*? — /,"");
      const path = index.get(project)?.path;
      const full = path && p.kind === "save" ? normalize(path + "/" + label) : "";
      const key = p.fileKey || full || JSON.stringify([project,label]);
      add("file",key,label,e);
      if (full && !full.includes("…") && p.text.length < 160) files.set(full,key);
    }
    if (sessions.has(p.source) || p.source === "missions" || p.source === "user") {
      references(e);
      textEvidence.push(e);
    }
  }
  // An exact observed path can connect a second project to an existing file.
  // Matching common basenames would falsely join unrelated assets.
  for (const e of textEvidence) {
    if (!/[\\/]/.test(e.text)) continue;
    const text = normalize(e.text);
    for (const [path,key] of files) {
      const i = text.indexOf(path);
      if (i >= 0 && (!i || /[\s("'=\x60]/.test(text[i-1])) && (!text[i+path.length] || /[\s)"',;\x60]/.test(text[i+path.length])))
        add("file",key,path.split("/").pop()!,e);
    }
  }
  for (const project of projects) for (const c of project.work) {
    if (s.paused || !s.sources[c.latest.source]?.enabled) continue;
    const base = {project:project.id,checkpoint:c.id};
    if (sessions.has(c.latest.source)) {
      const title = c.goal?.text || c.latest.text;
      add("conversation",c.id,title,{...base,text:c.outcome?.text ?? title,at:c.latest.at,source:c.latest.source});
    }
    const task = c.waiting ? c.blocker : c.unfinished;
    if (task && !c.done && (task.source==="user" || s.sources[task.source]?.enabled) &&
        (at == null || task.at <= at)) {
      add("task",c.id,task.text,{...base,text:task.text,at:task.at,source:task.source});
    }
  }
  for (const d of data.decisions) {
    if (at != null && d.at>at) continue;
    const project = d.projectId!;
    if (!index.has(project)) {
      // Without its folder a project is only known by its last handoff.
      const known = s.roots.find(r => r.id===project)?.path ?? s.checkpoints.find(c => c.projectId===project)?.projectLabel;
      const p = {id:project,name:known?.split(/[\\/]/).pop() || "Project "+project.slice(0,6),
        work:[],current:false,recommended:false};
      projects.push(p);
      index.set(project,p);
    }
    const e = {project,source:"Confirmed decision",at:d.at,text:d.evidence};
    add("decision",d.id,d.text,e);
    references({...e,text:d.text});
  }
  if (at == null && !s.paused) {
    if (s.sources.tasks?.enabled && s.sources.tasks.status === "fresh") for (const t of s.graphTasks ?? []) {
      for (const p of named(projects,t.title)) {
        const e={project:p.id,source:"Task due",at:t.due,text:t.title};
        add("task","deck/"+t.id,t.title,e);
        references(e);
      }
    }
    if (s.sources.calendar?.enabled && s.sources.calendar.status === "fresh") for (const meeting of s.meetings ?? []) {
      for (const p of named(projects,meeting.title)) for (const name of meeting.who.split(/[,;]/).map(n=>n.trim())) {
        if (!name || /^\d+|^(?:attendees?|participants?|unknown|organizer)$/i.test(name)) continue;
        add("person",name.toLowerCase(),name,{project:p.id,source:"Calendar",at:meeting.at,text:meeting.title});
      }
    }
  }
  const resources = [...items.values()];
  const dependencies = [...deps.values()];
  return {projects,connections,resources,dependencies,points};
}

export function owners(item: Item) { return [...new Set(item.evidence.map(e=>e.project))]; }

export function projectNodes(projects: Project[]): GraphNode[] {
  return projects.map(p=>({kind:"project",id:p.id,label:p.name,current:p.current,
    count:p.work.filter(c=>!c.done).length, attention:p.work.some(attention)}));
}

export function projectEdges(graph: ReturnType<typeof knowledge>, savedOnly:boolean): GraphEdge[] {
  const edges:GraphEdge[] = [];
  for (const dep of graph.dependencies) if (!savedOnly || dep.saved)
    edges.push({from:dep.from,to:dep.to,kind:"depends",label:dep.saved?"Depends on":"Possible dependency"});
  const pairs = new Set(edges.map(e=>JSON.stringify([e.from,e.to].sort())));
  function link(from:string,to:string,kind:GraphEdge["kind"]) {
    const id = JSON.stringify([from,to].sort());
    if (!pairs.has(id)) { edges.push({from,to,kind}); pairs.add(id); }
  }
  for (const e of graph.connections) if (e.saved || (e.ai && !savedOnly)) link(e.a,e.b,e.saved?"saved":"ai");
  if (!savedOnly) {
    for (const item of graph.resources) {
      const ids = owners(item);
      for (let i=0;i<ids.length;i++) for (let j=i+1;j<ids.length;j++) link(ids[i],ids[j],"shared");
    }
    for (const e of graph.connections) if (e.switches) link(e.a,e.b,"timing");
  }
  return edges;
}
