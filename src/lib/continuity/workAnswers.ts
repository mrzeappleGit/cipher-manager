import type { WorkAnswer } from "../../components/continuity/WorkQuestions";
import type { Answer, Checkpoint, Fact, MemoryGoal, Snapshot } from "./client";
import { planToday } from "./today";
import { sourceName } from "./sources";
import { workIntent } from "./workIntent";

type Section = WorkAnswer["sections"][number];
type Item = Section["items"][number];
type Evidence = Item["evidence"][number];
type Routes = ReadonlyMap<string, { to: string; sessionId?: string; title?: string } | null>;
type Topic = ReturnType<typeof workIntent>["topics"][number];

const labels: Record<Topic, string> = {
  current: "Current work", left: "Where you left off", blockers: "Open blockers", next: "What to do next",
};
const day = 86_400_000;
const normalize = (s: string) => s.replaceAll("\\", "/").replace(/^\/\/\?\//, "").replace(/\/+$/, "").toLowerCase();
const leaf = (s: string) => s.split(/[\\/]/).filter(Boolean).at(-1)?.trim();
const facts = (c: Checkpoint) => [c.goal, c.outcome, c.latest, c.unfinished, c.blocker].filter((f): f is Fact => !!f);
const stale = (at: number, now: number) => now - at >= day;
const changedStep = (c: Checkpoint) => c.action.provenance === "userConfirmed" && c.blocker && c.action.at > c.blocker.at;
const meaningful = (s: string) => !!s.trim() && !/^(yes|no|ok(ay)?|sure|continue|go ahead|yes,? go ahead|keep going|thanks|do it|[a-d])[.! ]*$/i.test(s.trim());

function fresh(s: Snapshot, source: string, now: number) {
  const x = s.sources[source];
  return x?.enabled && !x.needsReview && x.status === "fresh" && x.lastAt != null &&
    x.lastAt > 0 && x.lastAt <= now && now - x.lastAt <= 600_000;
}

// Only the desktop's current, assigned work can establish project scope.
// Never infer membership from a shared name, a file save or a URL.
export function workContext(s: Snapshot, now: number, routes: Routes) {
  const excluded = new Set<string>();
  const names = new Map<string, string>();
  const rules = s.exclusions.map(normalize).filter(Boolean);
  const blocked = (value: string) => rules.some(rule => normalize(value) === rule || normalize(value).startsWith(rule + "/"));
  if (!s.paused) for (const r of s.roots) {
    if (blocked(r.path)) excluded.add(r.id);
    else names.set(r.id, leaf(r.path) || "Project");
  }
  const work = s.paused ? [] : s.checkpoints.filter(c => {
    if (!c.projectId || excluded.has(c.projectId) || c.conflict || c.dismissed || c.relinked ||
        (c.projectLabel && blocked(c.projectLabel)) || (c.laterUntil && c.laterUntil > now) ||
        (c.lastUserAt && c.lastUserAt > now) || (c.completedAt && c.completedAt > now) ||
        !fresh(s, c.latest.source, now)) return false;
    return [...facts(c), c.action].every(f => f.at > 0 && f.at <= now &&
      (f.source === "user" ? f.provenance === "userConfirmed" : fresh(s, f.source, now)));
  });
  for (const c of work) {
    if (!names.has(c.projectId!)) names.set(c.projectId!, leaf(c.projectLabel ?? "") || routes.get(c.id)?.title || "Project");
  }
  const counts = new Map<string, number>();
  const projects = [...names].sort(([a], [b]) => a.localeCompare(b)).map(([id, name]) => {
    const key = name.toLowerCase();
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return { id, name, key, n };
  }).map(({ id, name, key, n }) => ({
    id, name: counts.get(key)! > 1 ? name + " (" + n + ")" : name,
  })).sort((a, b) => a.name.localeCompare(b.name));
  return { s, now, work, projects, routes };
}
type Context = ReturnType<typeof workContext>;

// Routes come from Resume's validated reader index, never from search text or a model.
function link(c: Checkpoint, routes: Routes) {
  const r = routes.get(c.id);
  if (!r || r.to !== c.latest.localRef || /[\\?#\s]|%(?:2f|5c|25|00|2e|3f|23)/i.test(r.to)) return {};
  if (["codex", "claude", "antigravity"].includes(c.latest.source) &&
      /^\/projects\/[^/]+\/sessions\/[^/]+$/.test(r.to)) return { to: r.to, linkLabel: "Open session" };
  if (c.latest.source === "missions" && /^\/missions\/m[a-z0-9-]+$/.test(r.to))
    return { to: r.to, linkLabel: "Open mission" };
  return {};
}

function citation(c: Checkpoint, f: Fact, routes: Routes): Evidence {
  const label = sourceName(f.source) + (f.provenance === "inferred" ? ", inferred" : "");
  return { label, text: f.text, at: f.at, ...(f.localRef === c.latest.localRef ? link(c, routes) : {}) };
}

function matches(text: string, terms: string[]) {
  if (!terms.length) return true;
  const tokens = new Set(text.normalize().toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu));
  return terms.every(term => tokens.has(term));
}

export function needsEarlierGoal(c: Checkpoint) {
  return !c.done && c.goal && !meaningful(c.goal.text) && ["codex", "claude", "antigravity"].includes(c.goal.source);
}

export function answerWork(ctx: Context, intent: ReturnType<typeof workIntent>, extra?: Answer, goals: MemoryGoal[] = []): WorkAnswer {
  const { s, now, projects, routes } = ctx;
  const { terms, topics, project } = intent;
  const names = new Map(projects.map(p => [p.id, p.name]));
  const title = (t: Topic) => t === "left" && intent.completedOnly ? "Completed work" : labels[t];
  const heading = topics.length === 1 ? title(topics[0]) : topics.length ? "Your work brief" : "Matching evidence";
  const empty = (summary: string): WorkAnswer => ({ heading, summary, sections: [] });
  if (s.paused) return empty("Private history is paused.");
  if (intent.issue) return empty(intent.issue);
  if (project && !names.has(project)) return empty("That project is unavailable. Choose another project.");
  const projectName = (c: Checkpoint) => names.get(c.projectId!)!;
  const all = ctx.work.filter(c => !project || c.projectId === project);
  const work = all.filter(c => matches([projectName(c), c.latest.source, ...facts(c).map(f => f.text)].join(" "), terms));
  const open = work.filter(c => !c.done);
  const focusOrder = (a: Checkpoint, b: Checkpoint) =>
    Number(b.id === s.recommendation.current?.id) - Number(a.id === s.recommendation.current?.id) ||
    (b.lastUserAt ?? 0) - (a.lastUserAt ?? 0) || b.latest.at - a.latest.at || a.id.localeCompare(b.id);
  const focus = open.filter(c => c.lastUserAt || c.goal).sort(focusOrder);
  const sections: Section[] = [];
  function add(title: string, items: Item[]) {
    if (items.length) sections.push({ title, items });
  }
  function from(c: Checkpoint, f: Fact, text: string, note?: string): Item {
    const evidence = [citation(c, f, routes)];
    if (f !== c.latest && f.text !== c.latest.text) evidence.push(citation(c, c.latest, routes));
    const caveat = stale(f.at, now) ? "Last known. Check for changes." :
      f.provenance === "inferred" ? "Inferred from activity." : "";
    return { project: projectName(c), text, note: [note, caveat].filter(Boolean).join(" "), evidence };
  }

  if (topics.includes("current")) {
    const seen = new Set<string>();
    const items: Item[] = [];
    for (const c of focus) {
      if (seen.has(c.projectId!)) continue;
      const prior = needsEarlierGoal(c) && goals.find(g => g.checkpoint === c.id && g.source === c.goal!.source &&
        g.goal.at < c.goal!.at && g.goal.at >= now - Math.min(30, s.retentionDays) * day && meaningful(g.text));
      const earlier = prior && { ...c.goal!, text: prior.text, at: prior.goal.at };
      const f = [c.goal, earlier || null, c.unfinished, c.outcome].find(f => f && meaningful(f.text));
      if (!f) continue;
      items.push(from(c, f, f.text, f === earlier ? "Earlier request in this session." :
        c.id === s.recommendation.current?.id ? "Most recent focus." :
        c.pinned ? "Pinned work." : "Open work."));
      seen.add(c.projectId!);
      if (items.length === (topics.length > 1 ? 1 : 4)) break;
    }
    add(labels.current, items);
  }

  if (topics.includes("left")) {
    const recent = [...work].sort((a, b) => b.latest.at - a.latest.at || a.id.localeCompare(b.id));
    const ordered = intent.completedOnly ? recent.filter(c => c.done)
      .sort((a, b) => (b.completedAt ?? b.latest.at) - (a.completedAt ?? a.latest.at)) :
      [...new Set([...focus, ...recent])];
    const items: Item[] = [];
    for (const c of ordered) {
      const result = c.outcome && c.outcome.at >= (c.lastUserAt ?? 0) && c.outcome.kind !== "suggestion" ? c.outcome : null;
      const f = c.done && c.goal ? c.goal : result ?? c.latest;
      const text = f.text.replace(/^\s*(next|next step|follow-up)\s*:.*$/gim, "").trim();
      if (!meaningful(text)) continue;
      items.push(from(c, f, text, c.done ? "Marked complete." : result ? "Last recorded result." :
        f.kind === "user" ? "Latest request. No later result recorded." : "Last recorded activity."));
      if (items.length === (topics.length > 1 ? 1 : 3)) break;
    }
    add(title("left"), items);
  }

  if (topics.includes("blockers")) {
    const blocked = open.filter(c => c.blocker && !changedStep(c)).sort(focusOrder);
    add(labels.blockers, blocked.slice(0, 5).map(c => from(c, c.blocker!, c.blocker!.text,
      c.waiting ? "Marked as waiting." : "Reported issue. Check whether it still applies.")));
  }

  if (topics.includes("next")) {
    // Use Overview's priority order and hidden-today choices. Only all-project
    // questions can include the general calendar and task feed.
    const scoped = !!project || terms.length > 0;
    const scope = { ...s, roots: [], checkpoints: work.map(c => ({ ...c, projectLabel: projectName(c) })),
      graphTasks: scoped ? [] : s.graphTasks, recommendation: scoped ? { ...s.recommendation,
        alternatives: [], suggested: s.recommendation.suggested?.localRef === "/deck" ? null : s.recommendation.suggested } : s.recommendation };
    const { priorities } = planToday(scope, [], now);
    add(labels.next, priorities.slice(0, 3).flatMap(p => {
      const c = work.find(c => "priority:" + c.id === p.id);
      if (c) {
        const f = c.unfinished ?? c.goal;
        return f ? [from(c, f, f.text, p.reason)] : [];
      }
      if (scoped || !p.links.some(l => l.to === "/deck")) return [];
      return [{ project: p.project, text: p.title, note: p.reason, evidence: p.evidence.map(e =>
        ({ ...e, to: "/deck", linkLabel: "Open Calendar & tasks" })) }];
    }));
  }

  if (!topics.length && terms.length) {
    const items: Item[] = [];
    for (const c of [...work].sort(focusOrder)) {
      const hit = facts(c).find(f => matches(f.text + " " + f.source, terms));
      if (hit) items.push(from(c, hit, hit.text));
      if (items.length === 4) break;
    }
    if (extra?.generation === s.generation) for (const h of extra.evidence) {
      if ((project && h.projectId !== project) || h.at > now || h.at <= 0 || !matches(h.text + " " + h.evidence, terms) ||
          items.some(i => i.text === h.text) || items.length >= 6) continue;
      const refs = h.sources.map(ref => all.find(c => c.id === ref.id && c.revision === ref.revision &&
        c.projectId === ref.projectId && fresh(s, ref.source, now)));
      if (refs.some(c => !c)) continue;
      if (["notes", "meetings"].includes(h.kind) && !all.some(c => c.projectId === h.projectId &&
          c.latest.source === h.kind && c.latest.at === h.at && c.latest.text === h.text)) continue;
      items.push({ project: h.projectId ? names.get(h.projectId) ?? "Saved project" : "All projects",
        text: h.text, note: h.lastKnown ? "Last known. Check for changes." : h.kind,
        evidence: [{ label: h.kind, text: h.evidence || h.text, at: h.at },
          ...refs.map(c => citation(c!, c!.latest, routes))] });
    }
    add("Saved evidence", items);
  }
  const absent = topics.filter(t => !sections.some(sec => sec.title === title(t)));
  const messages: Record<Topic, string> = {
    current: "No current objective recorded.", left: intent.completedOnly ? "No completed work recorded." : "No stopping point recorded.",
    blockers: "No open blockers recorded.", next: "No actionable next step recorded.",
  };
  const count = sections.reduce((n, section) => n + section.items.length, 0);
  const missing = absent.map(t => messages[t]).join(" ");
  const summary = !count ? terms.length || !topics.length ? "No matching evidence. Try a project name or a more specific work question." :
    missing : [project ? names.get(project) : "", missing].filter(Boolean).join(": ");
  const incomplete = Object.entries(s.sources).some(([k, x]) => x.enabled && !fresh(s, k, now));
  return { heading, summary, sections, notice: incomplete ?
    "Some sources are out of date or need review. Their activity is omitted." : undefined };
}
