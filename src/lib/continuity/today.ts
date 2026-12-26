import type { TodayItem } from "../../components/continuity/TodayPanel";
import type { Checkpoint, Fact, KnowledgeHit, Snapshot } from "./client";
import { problemMatches, problemFact } from "./patterns";
import { buildMap } from "./projectMap";

const day = 86_400_000;
export function nextLocalMidnight(now: number) {
  const end = new Date(now);
  return end.setHours(24, 0, 0, 0);
}

type Routes = ReadonlyMap<string, { to: string; sessionId?: string } | null>;
type Ranked = { rank: number; order: number; item: TodayItem };
const activity = (c: Checkpoint) => Math.max(c.latest.at, c.action.at, c.lastUserAt ?? 0, c.blocker?.at ?? 0);
const superseded = (c: Checkpoint) =>
  c.blocker && c.action.provenance === "userConfirmed" && c.action.at > c.blocker.at;
const evidence = (label: string, f: Fact) => ({ label, text: f.text, at: f.at });
const title = (text: string) => text.length > 135 ? text.slice(0, 132) + "…" : text;

export function planToday(s: Snapshot, knowledge: KnowledgeHit[], now: number, routes: Routes = new Map()) {
  const priorities: Ranked[] = [], signals: TodayItem[] = [];
  if (s.paused) return { priorities: [], signals, hiddenCount: 0 };
  const hidden = new Set(Object.entries(s.hiddenToday ?? {}).filter(([, until]) => until > now).map(([id]) => id));
  const fresh = (key: string) => {
    const source = s.sources[key];
    return source?.enabled && !source.needsReview && source.status === "fresh" &&
      (source.lastAt == null || (source.lastAt <= now && now - source.lastAt <= 600_000));
  };
  const valid = (f: Fact | null) => !f || (f.at > 0 && f.at <= now &&
    (f.source === "user" ? f.provenance === "userConfirmed" : fresh(f.source)));
  const work = s.checkpoints.filter(c => c.projectId && !c.conflict && !c.dismissed &&
    !(c.laterUntil && c.laterUntil > now) && fresh(c.latest.source) && activity(c) <= now &&
    [c.latest, c.blocker, c.goal, c.outcome, c.unfinished, c.action].every(valid))
    .sort((a, b) => activity(b) - activity(a) || a.id.localeCompare(b.id));
  const byId = new Map(work.map(c => [c.id, c]));
  const projects = new Map(buildMap({ ...s, checkpoints: work }, now).projects.map(p => [p.id, p.name]));
  const name = (c: Checkpoint) => projects.get(c.projectId!)!;
  const links = (...items: Checkpoint[]) => {
    const result: TodayItem["links"] = [];
    for (const c of items) {
      const route = routes.get(c.id);
      if (route && !result.some(l => l.to === route.to)) result.push({ to: route.to,
        label: items.length > 1 ? "Open " + name(c) : route.sessionId ? "Open session" : "Open mission" });
    }
    if (result.length < items.length) result.push({ label: "Project map", to: "/map" });
    return result;
  };

  // Deck has already applied local deferrals. Check the clock again while Overview is open.
  const end = nextLocalMidnight(now);
  const deckIds = new Set<string>();
  function deck(id: string, label: string, source: string, due?: number, fetched?: number) {
    const meeting = source === "calendar";
    if (!fresh(source) || !due || due <= 0 || (!meeting && due >= end) || !fetched || fetched > now || now - fetched > 600_000 ||
        (meeting && (due < now || due - now > 900_000)) || deckIds.has(id)) return;
    deckIds.add(id);
    const reason = meeting ? "Starts in the next 15 minutes." : due < now ? "This task is overdue." : "Due today.";
    priorities.push({ rank: meeting ? 1 : due < now ? 2 : 3, order: due, item: {
      id: "priority:" + id, kind: "priority", title: title(label), project: meeting ? "Calendar" : "Tasks",
      reason, evidence: [{ label: meeting ? "Starts" : "Due", text: label, at: due }],
      links: [{ label: "Open Calendar & tasks", to: "/deck" }],
    } });
  }
  const { suggested, alternatives, current } = s.recommendation;
  for (const choice of [suggested, ...alternatives]) {
    if (choice && !choice.lastKnown && choice.localRef === "/deck" && ["tasks", "calendar"].includes(choice.source))
      deck(choice.id, choice.label, choice.source, choice.dueAt, choice.fetchedAt);
  }
  for (const t of s.graphTasks ?? []) deck(t.id, t.title, "tasks", t.due, t.fetchedAt);

  const open = work.filter(c => !c.done);
  const blocked = open.filter(c => c.blocker && !superseded(c) && !c.relinked);
  const needed = new Map<string, Checkpoint>();
  const recheck = new Set<string>();
  const completed = work.filter(c => c.done && !c.relinked && c.completedAt && c.completedAt <= now)
    .sort((a, b) => b.completedAt! - a.completedAt!);
  for (const c of blocked) {
    const blocker = c.blocker!;
    const requires = new Set((s.dependencies ?? []).filter(([from, to]) =>
      from === c.projectId && from !== to).map(([, to]) => to));
    for (const id of requires) if (!needed.has(id)) needed.set(id, c);
    const done = completed.find(d => requires.has(d.projectId!) && d.completedAt! > blocker.at);
    if (!done) continue;
    recheck.add(c.id);
    const result = [done.outcome, done.goal, done.latest].find(f => f && f.at <= done.completedAt! && f.kind !== "failed");
    signals.push({ id: "unblocked:" + c.id, kind: "unblocked", project: name(c),
      title: title("Recheck " + blocker.text),
      reason: "Work in " + name(done) + " finished after this blocker was recorded.",
      caution: "Check that this result covers what you need. The blocker is still open.",
      evidence: [evidence("Blocker", blocker), { label: name(done) + ", completed",
        text: result?.text || "Marked done", at: done.completedAt! }], links: links(c, done) });
  }

  const solutions = knowledge.filter(h => h.kind === "solution" && h.at > 0 && h.at <= now &&
    (!h.projectId || projects.has(h.projectId)) && h.sources.every(ref => {
      const c = byId.get(ref.id);
      return c && !c.relinked && fresh(ref.source) && ref.projectId === c.projectId &&
        (!h.projectId || h.projectId === ref.projectId) && ref.at <= h.at;
    }));
  for (const { issue, related, solution } of problemMatches(work.filter(c => !c.relinked && !superseded(c)), solutions)) {
    const report = (c: Checkpoint) => evidence(name(c), problemFact(c)!);
    if (solution) {
      const source = byId.get(solution.sources[0]?.id);
      signals.push({ id: "solution:" + issue.id, kind: "solution", project: name(issue),
        title: title(solution.text), reason: "A fix you confirmed" +
          (solution.projectId ? " in " + projects.get(solution.projectId) : "") + " matches this report.",
        caution: solution.lastKnown ? "Older evidence. Check that the fix still applies." : "Check applicability before using this fix.",
        evidence: [report(issue), { label: "Saved solution", text: solution.text, at: solution.at },
          { label: "Why it worked", text: solution.evidence, at: solution.at }],
        links: source ? links(issue, source) : links(issue) });
    }
    if (related) signals.push({ id: "recurring:" + issue.id, kind: "recurring", project: name(issue),
      title: title(problemFact(issue)!.text), reason: "A similar problem appeared in " + name(related) + ".",
      evidence: [report(issue), report(related)], links: links(issue, related) });
  }

  for (const c of open) {
    const waiting = c.waiting && !superseded(c);
    const step = waiting ? c.blocker : c.unfinished ?? (c.pinned ? c.goal : null);
    if (!step) continue;
    const age = now - activity(c);
    const facts = [evidence(waiting ? "Waiting on" : c.unfinished ? "Next step" : "Pinned goal", step)];
    if (c.latest.text !== step.text) facts.push(evidence("Last activity", c.latest));
    const common = { project: name(c), title: title(step.text), evidence: facts, links: links(c) };
    if (age >= 3 * day && !recheck.has(c.id)) {
      signals.push({ ...common, id: "stalled:" + c.id, kind: "stalled",
        reason: "No recorded activity on this " + (waiting ? "blocker" : "step") + " for " + Math.floor(age / day) + " days." });
    }
    if (waiting) continue;
    const dependency = !c.relinked && needed.get(c.projectId!);
    const [rank, reason]: [number, string] = c.pinned ? [0, "You pinned this work."] :
      dependency ? [4, name(dependency) + " is blocked and depends on this project."] :
      c.id === suggested?.id || c.id === current?.id ? [5, "Next step from your recent work."] :
      c.projectId === byId.get(current?.id ?? "")?.projectId ? [6, "Open step in your current project."] :
      [7, "Unfinished step from a saved handoff."];
    priorities.push({ rank, order: -Math.max(step.at, c.lastUserAt ?? 0), item: {
      ...common, id: "priority:" + c.id, kind: "priority", reason,
      caution: now - step.at >= day ? "Last known step. Check before continuing." :
        step.provenance === "inferred" ? "Suggested from activity. Verify this step." : undefined,
    } });
  }
  priorities.sort((a, b) => a.rank - b.rank || a.order - b.order || a.item.id.localeCompare(b.item.id));
  const visible = (item: TodayItem) => !hidden.has(item.id);
  return { priorities: priorities.map(p => p.item).filter(visible).slice(0, 5),
    signals: signals.filter(visible).slice(0, 8), hiddenCount: hidden.size };
}
