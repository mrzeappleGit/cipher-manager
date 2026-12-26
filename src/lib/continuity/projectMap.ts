import type { Checkpoint, ProjectMatch, Snapshot } from "./client";

export type Project = {
  id: string;
  name: string;
  path?: string;
  work: Checkpoint[];
  current: boolean;
  recommended: boolean;
};

export type Connection = {
  a: string;
  b: string;
  saved: boolean;
  ai?: ProjectMatch;
  switches: number;
  lastPair?: [number, number];
};

export function workState(c: Checkpoint, now: number) {
  if (c.done) return "Done";
  if (c.conflict) return "Review";
  if (c.waiting) return "Waiting";
  if (c.blocker) return "Blocked";
  if (c.laterUntil && c.laterUntil > now) return "Later";
  return "Open";
}

export function attention(c: Checkpoint) {
  return !c.done && !!(c.blocker || c.conflict || c.waiting);
}

const hour = 3_600_000;
const clean = (path: string) => path.replace(/^\\\\\?\\/, "").replaceAll("/", "\\").replace(/\\+$/, "");
const leaf = (path: string) => clean(path).split("\\").pop()?.trim() || path;

export function buildMap(s: Snapshot, now: number, matches: ProjectMatch[] = []) {
  const index = new Map<string, Project>();
  function add(id: string, name: string, path?: string) {
    const project: Project = { id, name, path, work: [], current: false, recommended: false };
    index.set(id, project);
    return project;
  }
  const excluded = s.exclusions.map(p => clean(p).toLowerCase()).filter(Boolean);
  for (const root of s.roots) {
    const path = clean(root.path);
    const lower = path.toLowerCase();
    if (!excluded.some(p => lower === p || lower.startsWith(p + "\\"))) add(root.id, leaf(path), path);
  }
  const activity: { id: string; at: number }[] = [];
  for (const c of s.checkpoints) {
    if (!c.projectId || c.dismissed) continue;
    const id = c.projectId;
    const p = index.get(id) ?? add(id, c.projectLabel ? leaf(c.projectLabel) : "Project " + id.slice(0, 6));
    p.work.push(c);
    p.current ||= c.id === s.recommendation.current?.id;
    p.recommended ||= c.id === s.recommendation.suggested?.id;
    // Use the last actual user contribution to an objective, never background saves,
    // completion timestamps or text similarity. These links are never persisted.
    if (c.lastUserAt && c.lastUserAt <= now && now - c.lastUserAt <= 7 * 24 * hour &&
        !s.paused && s.sources[c.latest.source]?.enabled &&
        ["codex", "claude", "antigravity"].includes(c.latest.source)) {
      activity.push({ id, at: c.lastUserAt });
    }
  }
  const projects = [...index.values()];
  const labels = new Map<string, number>();
  for (const p of projects) labels.set(p.name, (labels.get(p.name) ?? 0) + 1);
  const priority = (c: Checkpoint) => c.done ? 0 : c.id === s.recommendation.current?.id ? 4 :
    c.id === s.recommendation.suggested?.id ? 3 : c.pinned ? 2 : 1;
  for (const p of projects) {
    if (labels.get(p.name)! > 1) p.name += ` (${p.id.slice(0, 6)})`;
    p.work.sort((a, b) => priority(b) - priority(a) || b.latest.at - a.latest.at || a.id.localeCompare(b.id));
  }
  projects.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.recommended) - Number(a.recommended) ||
    (b.work[0]?.latest.at ?? 0) - (a.work[0]?.latest.at ?? 0) || a.name.localeCompare(b.name));

  const edges = new Map<string, Connection>();
  function connect(u: string, v: string) {
    if (u === v || !index.has(u) || !index.has(v)) return;
    const [a, b] = [u, v].sort();
    const key = JSON.stringify([a, b]);
    const edge: Connection = edges.get(key) ?? { a, b, saved: false, switches: 0 };
    edges.set(key, edge);
    return edge;
  }
  for (const [a, b] of s.projectLinks ?? []) {
    const edge = connect(a, b);
    if (edge) edge.saved = true;
  }
  if (s.aiLinks && !s.paused) {
    const degree = new Map<string, number>();
    for (const m of matches) {
      const pair = [m.a, m.b];
      if (pair.some(id => (degree.get(id) ?? 0) >= 3) ||
          s.hiddenMatches?.some(([a,b]) => pair.includes(a) && pair.includes(b))) continue;
      const edge = connect(m.a, m.b);
      if (!edge || edge.saved || edge.ai) continue;
      edge.ai = m;
      for (const id of pair) degree.set(id,(degree.get(id) ?? 0) + 1);
    }
  }
  activity.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  for (let i = 1; i < activity.length; i++) {
    const prev = activity[i - 1], next = activity[i];
    if (next.at === prev.at || next.at - prev.at > hour) continue;
    const edge = connect(prev.id, next.id);
    if (edge) {
      edge.switches++;
      edge.lastPair = [prev.at, next.at];
    }
  }
  return { projects, connections: [...edges.values()] };
}

export function neighbor(edge: Connection, id: string) {
  return edge.a === id ? edge.b : edge.b === id ? edge.a : null;
}
